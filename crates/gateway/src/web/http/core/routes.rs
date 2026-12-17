use super::{ecosystem, StatusCode, WebError};

#[derive(Clone, Copy)]
enum RouteMethods {
    Get,
    Post,
    GetPost,
    GetPostPut,
}

impl RouteMethods {
    fn accepts(self, method: &str) -> bool {
        match self {
            Self::Get => method == "GET",
            Self::Post => method == "POST",
            Self::GetPost => matches!(method, "GET" | "POST"),
            Self::GetPostPut => matches!(method, "GET" | "POST" | "PUT"),
        }
    }
}

pub(super) fn allowlisted_core_path(
    method: &str,
    path: &str,
    query: Option<&str>,
) -> Result<String, WebError> {
    if path.starts_with("ecosystem/") {
        return ecosystem::path(method, path, query);
    }
    let segments: Vec<&str> = path.split('/').collect();
    let (core_path, methods) = match segments.as_slice() {
        ["profile"] => ("/v1/profile".to_owned(), RouteMethods::Get),
        ["runtime", "manifest"] => ("/v1/runtime/manifest".to_owned(), RouteMethods::Get),
        ["runtime", "readiness"] => ("/v1/runtime/readiness".to_owned(), RouteMethods::Get),
        ["runtime", "doctor"] => ("/v1/runtime/doctor".to_owned(), RouteMethods::Get),
        ["runs"] => ("/v1/runs".to_owned(), RouteMethods::GetPost),
        ["runs", run] => (format!("/v1/runs/{run}"), RouteMethods::Get),
        ["runs", run, "events"] => (format!("/v1/runs/{run}/events"), RouteMethods::Get),
        ["runs", run, "answer"] => (format!("/v1/runs/{run}/answer"), RouteMethods::Get),
        ["runs", run, "pending"] => (format!("/v1/runs/{run}/pending"), RouteMethods::Get),
        ["runs", run, "adjust"] => (format!("/v1/runs/{run}/adjust"), RouteMethods::Post),
        ["runs", run, "control"] => (format!("/v1/runs/{run}/control"), RouteMethods::Post),
        ["runs", run, "trace"] => (format!("/v1/runs/{run}/trace"), RouteMethods::Get),
        ["sessions", session, "approvals"] => (
            format!("/v1/sessions/{session}/approvals"),
            RouteMethods::Get,
        ),
        ["jobs"] => ("/v1/jobs".to_owned(), RouteMethods::GetPost),
        ["workbench", "bot-plans"] => ("/v1/jobs".to_owned(), RouteMethods::Post),
        ["jobs", intention, "cancel"] => {
            (format!("/v1/jobs/{intention}/cancel"), RouteMethods::Post)
        }
        ["workspace"] => ("/v1/brain/workspace".to_owned(), RouteMethods::Get),
        ["dashboard"] => ("/v1/brain/dashboard".to_owned(), RouteMethods::Get),
        ["workbench", "query"] => ("/v1/brain/workbench/query".to_owned(), RouteMethods::Post),
        ["workbench", "material"] => (
            "/v1/brain/workbench/material".to_owned(),
            RouteMethods::Post,
        ),
        ["workbench", "material-lifecycle"] => (
            "/v1/brain/workbench/material-lifecycle".to_owned(),
            RouteMethods::Post,
        ),
        ["workbench", "review"] => ("/v1/brain/workbench/review".to_owned(), RouteMethods::Post),
        ["workbench", "excerpt"] => ("/v1/brain/workbench/excerpt".to_owned(), RouteMethods::Post),
        ["workbench", "remote-check"] => (
            "/v1/brain/workbench/remote-check".to_owned(),
            RouteMethods::Post,
        ),
        ["workbench", "correction"] => (
            "/v1/brain/workbench/correction".to_owned(),
            RouteMethods::Post,
        ),
        ["workbench", "corrections", "query"] => (
            "/v1/brain/workbench/corrections/query".to_owned(),
            RouteMethods::Post,
        ),
        ["workbench", "proposal"] => (
            "/v1/brain/workbench/proposal".to_owned(),
            RouteMethods::Post,
        ),
        ["projects"] => ("/v1/brain/projects".to_owned(), RouteMethods::GetPost),
        ["projects", "status"] => ("/v1/brain/projects/status".to_owned(), RouteMethods::Get),
        ["mcp", "discovery"] => ("/v1/managed/mcp/discovery".to_owned(), RouteMethods::Post),
        ["mcp", "discovery", run, action @ ("publish" | "verify")] => (
            format!("/v1/managed/mcp/discovery/{run}/{action}"),
            RouteMethods::Post,
        ),
        ["projects", "supervision"] => (
            "/v1/brain/projects/supervision".to_owned(),
            RouteMethods::Post,
        ),
        ["learning", "goals"] => ("/v1/brain/learning/goals".to_owned(), RouteMethods::Post),
        ["learning", "answer"] => ("/v1/brain/learning/answer".to_owned(), RouteMethods::Post),
        ["learning", "resolve"] => ("/v1/brain/learning/resolve".to_owned(), RouteMethods::Post),
        ["artifacts", "upload"] => ("/v1/artifacts/upload".to_owned(), RouteMethods::Post),
        ["artifacts", "query"] => ("/v1/artifacts/query".to_owned(), RouteMethods::Post),
        ["artifacts", artifact] => (format!("/v1/artifacts/{artifact}"), RouteMethods::Get),
        ["workspaces", workspace, "charter"] => (
            format!("/v1/workspaces/{workspace}/charter"),
            RouteMethods::GetPostPut,
        ),
        ["evals", "cases"] => ("/v1/evals/cases".to_owned(), RouteMethods::Get),
        ["evals", "run"] => ("/v1/evals/run".to_owned(), RouteMethods::Post),
        ["evals", eval] => (format!("/v1/evals/{eval}"), RouteMethods::Get),
        _ => {
            return Err(WebError::new(
                StatusCode::NOT_FOUND,
                "NotFound",
                "请求路径不存在",
            ))
        }
    };

    if !methods.accepts(method) {
        return Err(WebError::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "MethodNotAllowed",
            "请求方法不适用于该路径",
        ));
    }

    for segment in segments.iter().filter(|segment| {
        !matches!(
            **segment,
            "profile"
                | "runtime"
                | "manifest"
                | "readiness"
                | "doctor"
                | "runs"
                | "events"
                | "answer"
                | "control"
                | "adjust"
                | "trace"
                | "sessions"
                | "approvals"
                | "jobs"
                | "cancel"
                | "workspace"
                | "dashboard"
                | "projects"
                | "learning"
                | "goals"
                | "resolve"
                | "workspaces"
                | "charter"
                | "evals"
                | "cases"
                | "run"
                | "candidates"
                | "review"
                | "workbench"
                | "query"
                | "proposal"
                | "artifacts"
                | "upload"
        )
    }) {
        forme_protocol::validate_product_id(segment).map_err(|_| WebError::invalid())?;
    }

    match query {
        None => Ok(core_path),
        Some(value) if matches!(segments.as_slice(), ["runs", _, "events"]) => {
            let (value, suffix) = if let Some(base) = value.strip_suffix("&live=1&follow=1") {
                (base, "&live=1&follow=1")
            } else if let Some(base) = value.strip_suffix("&live=1") {
                (base, "&live=1")
            } else {
                (value, "")
            };
            let after = value
                .strip_prefix("after=")
                .filter(|after| {
                    !after.is_empty() && after.bytes().all(|byte| byte.is_ascii_digit())
                })
                .ok_or_else(WebError::invalid)?;
            let after = after.parse::<u64>().map_err(|_| WebError::invalid())?;
            Ok(format!("{core_path}?after={after}{suffix}"))
        }
        Some(value) if method == "GET" && matches!(segments.as_slice(), ["artifacts", _]) => {
            let session = value
                .strip_prefix("session=")
                .filter(|value| {
                    !value.is_empty()
                        && value.len() <= 256
                        && value.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric()
                                || matches!(byte, b'%' | b':' | b'_' | b'-')
                        })
                })
                .ok_or_else(WebError::invalid)?;
            Ok(format!("{core_path}?session={session}"))
        }
        Some(_) => Err(WebError::invalid()),
    }
}
