//! Web session to core gateway adapter.
use serde::Deserialize;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use forme_protocol as p;

use super::{auth, security, WebError, WebState};
use crate::web::identity::WebIdentityService;

#[derive(Deserialize)]
struct RuntimeWorkspaceSnapshot {
    agent_profile: p::AgentProfileRef,
    #[serde(default)]
    composer_models: Vec<p::ComposerModel>,
    schema_version: p::SchemaVersion,
    workspace: p::WorkspaceRef,
}

#[path = "core/commands.rs"]
mod commands;
#[path = "core/ecosystem.rs"]
mod ecosystem;
#[path = "core/follow.rs"]
mod follow;
pub(super) use follow::StreamSlots;

pub(super) async fn upload(
    State(state): State<Arc<WebState>>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, WebError> {
    forward(
        state,
        Method::POST,
        "artifacts/upload".into(),
        uri.query(),
        headers,
        body,
        true,
    )
    .await
}

pub(super) async fn read(
    State(state): State<Arc<WebState>>,
    uri: Uri,
    Path(path): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, WebError> {
    forward(state, Method::GET, path, uri.query(), headers, body, false).await
}

pub(super) async fn mutate(
    State(state): State<Arc<WebState>>,
    uri: Uri,
    Path(path): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, WebError> {
    forward(state, Method::POST, path, uri.query(), headers, body, true).await
}

pub(super) async fn replace(
    State(state): State<Arc<WebState>>,
    uri: Uri,
    Path(path): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, WebError> {
    forward(state, Method::PUT, path, uri.query(), headers, body, true).await
}

async fn forward(
    state: Arc<WebState>,
    method: Method,
    path: String,
    query: Option<&str>,
    headers: HeaderMap,
    body: Bytes,
    mutation: bool,
) -> Result<Response, WebError> {
    let client = state.core.clone().ok_or_else(|| {
        WebError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "CoreIntegrationPending",
            "主脑服务尚未配置，请使用本机维护工具",
        )
    })?;
    let command_key = if mutation {
        Some(auth::key(&headers)?.to_owned())
    } else {
        None
    };
    let binding = if mutation {
        auth::mutation(&headers)?
    } else {
        super::super::identity::WebRequestBinding {
            mutation: false,
            csrf: None,
        }
    };
    let cookie = security::cookie(&headers, security::SESSION_COOKIE)?
        .ok_or(crate::web::identity::AuthError::Unauthenticated)?;
    let owner = state
        .blocking(false, move |identity| {
            identity.authenticate(&cookie, binding)
        })
        .await?;
    let _fence_gate = state.core_access().await?;
    let requested_core_path = allowlisted_core_path(method.as_str(), &path, query)?;
    if requested_core_path.ends_with("&live=1&follow=1") {
        if !body.is_empty() || method != Method::GET {
            return Err(WebError::invalid());
        }
        return follow::open(state, client, owner, requested_core_path).await;
    }
    let mut workbench_receipt = None;
    let mut proposal_recovery = None;
    let (core_path, body) = if method == Method::POST && path == "workbench/bot-plans" {
        let plan: crate::web::identity::bot_plans::BotPlan =
            serde_json::from_slice(&body).map_err(|_| WebError::invalid())?;
        if command_key.as_deref() != Some(plan.command.as_str()) {
            return Err(WebError::invalid());
        }
        let bound_owner = owner.clone();
        let command = state
            .blocking(false, move |identity| identity.bot_plan(&bound_owner, plan))
            .await?;
        (
            requested_core_path,
            serde_json::to_vec(&command).map_err(|_| WebError::invalid())?,
        )
    } else if method == Method::POST && path == "runs" {
        let mut wire: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| WebError::invalid())?;
        let composer: Option<p::ComposerOptions> = wire
            .as_object_mut()
            .and_then(|object| object.remove("composer"))
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| WebError::invalid())?;
        let body = serde_json::to_vec(&wire).map_err(|_| WebError::invalid())?;
        let bound = commands::bind_body(
            method.as_str(),
            &path,
            &body,
            owner.view(),
            command_key.as_deref(),
        )?;
        let request: p::RunRequest =
            serde_json::from_slice(&bound).map_err(|_| WebError::invalid())?;
        let client_for_default = client.clone();
        let owner_binding = owner.core_binding();
        let lease = state
            .admission
            .acquire()
            .map_err(|_| crate::web::identity::AuthError::Unavailable)?;
        let permit = state
            .reads
            .clone()
            .try_acquire_owned()
            .map_err(|_| crate::web::identity::AuthError::Busy)?;
        let manifest = tokio::task::spawn_blocking(move || {
            let (_lease, _permit) = (lease, permit);
            client_for_default.request(&owner_binding, "GET", "/v1/runtime/manifest", &[])
        })
        .await
        .map_err(|_| {
            WebError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "CoreUnavailable",
                "主脑服务不可用",
            )
        })?
        .map_err(|_| {
            WebError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "CoreUnavailable",
                "主脑服务不可用",
            )
        })?;
        if manifest.status != StatusCode::OK.as_u16() {
            return Err(WebError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "CoreUnavailable",
                "无法确认主脑当前工作空间",
            ));
        }
        let runtime: RuntimeWorkspaceSnapshot =
            serde_json::from_slice(&manifest.body).map_err(|_| WebError::invalid())?;
        if runtime.schema_version != p::SchemaVersion(1) || runtime.workspace.0.trim().is_empty() {
            return Err(WebError::invalid());
        }
        if let Some(options) = &composer {
            options
                .validate(&runtime.composer_models)
                .map_err(|_| WebError::invalid())?;
            if runtime.agent_profile != request.agent_profile {
                return Err(WebError::invalid());
            }
        }
        let settings = composer.clone();
        let owner_for_binding = owner.clone();
        let request_for_binding = request.clone();
        let predecessor = super::next_turn::predecessor(
            &state,
            &owner,
            &request,
            &runtime.agent_profile,
            composer.as_ref(),
        )
        .await?;
        let default_workspace = runtime.workspace;
        let stored = state
            .blocking(false, move |identity| {
                identity.bind_scoped_run(
                    &owner_for_binding,
                    &request_for_binding,
                    &default_workspace,
                    predecessor,
                    settings.as_ref(),
                )
            })
            .await?;
        state.next_turns.mark_bound(&owner, &request);
        let submission = p::WorkbenchRunSubmission {
            schema_version: p::SchemaVersion(1),
            session: p::SessionId(request.session.0.clone()),
            workspace: stored.workspace,
            request: request.clone(),
        };
        submission.validate().map_err(|_| WebError::invalid())?;
        workbench_receipt = Some((owner.clone(), request, stored.run, composer.clone()));
        let submission = match composer {
            None => p::SignedWorkbenchTurn::Legacy(submission),
            Some(composer) => p::SignedWorkbenchTurn::Configured {
                submission,
                composer,
            },
        };
        (
            "/v1/workbench/runs".to_owned(),
            serde_json::to_vec(&submission).map_err(|_| WebError::invalid())?,
        )
    } else {
        let bound = commands::bind_body(
            method.as_str(),
            &path,
            &body,
            owner.view(),
            command_key.as_deref(),
        )?;
        if method == Method::POST && path == "jobs" {
            let command: p::ScheduleCommand =
                serde_json::from_slice(&bound).map_err(|_| WebError::invalid())?;
            let bound_owner = owner.clone();
            state
                .blocking(false, move |identity| {
                    identity.check_general_job(&bound_owner, &command)
                })
                .await?;
        }
        if method == Method::POST && path == "workbench/proposal" {
            let command: p::WorkbenchProposalCommand =
                serde_json::from_slice(&bound).map_err(|_| WebError::invalid())?;
            let record_owner = owner.clone();
            let record_command = command.clone();
            state
                .blocking(false, move |identity| {
                    identity.prepare_workbench_proposal(&record_owner, &record_command)
                })
                .await?;
            proposal_recovery = Some((owner.clone(), command));
        }
        (requested_core_path, bound)
    };
    let method_name = method.as_str().to_owned();
    let owner_binding = owner.core_binding();
    let lease = state
        .admission
        .acquire()
        .map_err(|_| crate::web::identity::AuthError::Unavailable)?;
    let permit = state
        .reads
        .clone()
        .try_acquire_owned()
        .map_err(|_| crate::web::identity::AuthError::Busy)?;
    let response = tokio::task::spawn_blocking(move || {
        let (_lease, _permit) = (lease, permit);
        client.request(&owner_binding, &method_name, &core_path, &body)
    })
    .await
    .map_err(|_| {
        WebError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "CoreUnavailable",
            "主脑服务不可用",
        )
    })?
    .map_err(|_| {
        WebError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "CoreUnavailable",
            "主脑服务不可用",
        )
    })?;
    let status = StatusCode::from_u16(response.status).map_err(|_| {
        WebError::new(
            StatusCode::BAD_GATEWAY,
            "CoreProtocolError",
            "主脑响应状态无效",
        )
    })?;
    if !status.is_success() {
        if status == StatusCode::CONFLICT {
            if let Some((recovery_owner, command)) = proposal_recovery.take() {
                state
                    .blocking(false, move |identity| {
                        identity.reject_workbench_proposal_conflict(&recovery_owner, &command)
                    })
                    .await?;
            }
        }
        return Err(WebError::new(
            status,
            if status == StatusCode::CONFLICT {
                "Conflict"
            } else {
                "CoreCommandRejected"
            },
            "主脑未接受该请求，请刷新当前状态并检查权限或操作绑定",
        ));
    }
    if let Some((receipt_owner, receipt_request, expected_run, composer)) = workbench_receipt {
        let run: p::RunId = serde_json::from_slice(&response.body).map_err(|_| {
            WebError::new(
                StatusCode::BAD_GATEWAY,
                "CoreProtocolError",
                "主脑运行回执无效",
            )
        })?;
        if expected_run
            .as_ref()
            .is_some_and(|expected| expected != &run)
        {
            return Err(WebError::new(
                StatusCode::BAD_GATEWAY,
                "CoreProtocolError",
                "主脑返回的原运行回执不一致",
            ));
        }
        let confirmed = state
            .blocking(false, move |identity| {
                identity.record_composed_run(
                    &receipt_owner,
                    &receipt_request,
                    &run,
                    composer.as_ref(),
                )?;
                Ok(receipt_request)
            })
            .await?;
        state.next_turns.complete(&owner, &confirmed);
    }
    if let Some((recovery_owner, command)) = proposal_recovery {
        let receipt: p::WorkbenchCommandReceipt =
            serde_json::from_slice(&response.body).map_err(|_| {
                WebError::new(
                    StatusCode::BAD_GATEWAY,
                    "CoreProtocolError",
                    "主脑提议处置回执无效",
                )
            })?;
        let binding = p::canonical_digest(&(
            p::VerifiedPrincipal(recovery_owner.view().owner.0.clone()),
            &command,
        ))
        .map_err(|_| {
            WebError::new(
                StatusCode::BAD_GATEWAY,
                "CoreProtocolError",
                "主脑提议处置回执无效",
            )
        })?;
        if receipt.schema_version != p::SchemaVersion(1)
            || receipt.command != command.command
            || receipt.binding != binding
        {
            return Err(WebError::new(
                StatusCode::BAD_GATEWAY,
                "CoreProtocolError",
                "主脑提议处置回执与原操作不匹配",
            ));
        }
        if receipt.status != p::WorkbenchCommandStatus::Unknown {
            state
                .blocking(false, move |identity| {
                    identity.finish_workbench_proposal(&recovery_owner, &command, &receipt)
                })
                .await?;
        }
    }
    let mut output = (status, response.body).into_response();
    if let Some(content_type) = response.content_type {
        if let Ok(value) = HeaderValue::from_str(&content_type) {
            output.headers_mut().insert("content-type", value);
        }
    }
    if let Some(content_disposition) = response.content_disposition {
        if content_disposition != "attachment" {
            return Err(WebError::new(
                StatusCode::BAD_GATEWAY,
                "CoreProtocolError",
                "主脑附件响应处置头无效",
            ));
        }
        output.headers_mut().insert(
            "content-disposition",
            HeaderValue::from_static("attachment"),
        );
    }
    output
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(output)
}

#[path = "core/routes.rs"]
mod routes;
use routes::allowlisted_core_path;

#[cfg(test)]
#[path = "core/discovery_tests.rs"]
mod discovery_tests;
#[cfg(test)]
#[path = "core/tests.rs"]
mod tests;
