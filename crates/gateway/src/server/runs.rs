//! HTTP runs responsibilities; no independent runtime or writer.
use super::*;
mod follow;

pub(super) async fn control_profile(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
) -> Result<Json<p::ControlProfile>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.control_profile(p::SurfaceRef("surface:local-web".into()), auth))
        .await
        .map(Json)
}

pub(super) async fn submit_run(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    Json(request): Json<p::RunRequest>,
) -> Result<(StatusCode, Json<p::RunId>), ApiError> {
    let auth = state.authorize(&headers, true)?;
    let gateway = state.gateway.clone();
    let run = state
        .blocking(move || gateway.start_run(request, auth))
        .await?;
    Ok((StatusCode::ACCEPTED, Json(run)))
}

pub(super) async fn submit_workbench_run(
    State(state): State<Arc<HttpState>>,
    assertion: Option<Extension<web_bridge::WebBridgeAssertion>>,
    headers: HeaderMap,
    Json(turn): Json<p::SignedWorkbenchTurn>,
) -> Result<(StatusCode, Json<p::RunId>), ApiError> {
    let Some(Extension(assertion)) = assertion else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "workbench runs require the authenticated Web bridge",
        ));
    };
    let encoded = serde_json::to_vec(&turn).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "workbench run could not be encoded",
        )
    })?;
    let (submission, composer) = match turn {
        p::SignedWorkbenchTurn::Configured {
            submission,
            composer,
        } => (submission, Some(composer)),
        p::SignedWorkbenchTurn::Legacy(submission) => (submission, None),
    };
    submission
        .validate()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "workbench run binding is invalid"))?;
    let auth = state.authorize(&headers, true)?;
    let owner = match auth.principal {
        forme_communication::AuthPrincipal::Owner(owner)
            if owner == state.owner && owner.0 == assertion.0.owner.0 =>
        {
            owner
        }
        _ => {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "workbench run owner does not match the bridge assertion",
            ));
        }
    };

    if assertion.0.request_digest
        != p::canonical_digest(&(
            p::SchemaVersion(1),
            "forme-web-core-request-v1",
            "POST",
            "/v1/workbench/runs",
            encoded,
        ))
        .map_err(ApiError::from)?
    {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "workbench run does not match the bridge assertion",
        ));
    }
    let runtime = state.runtime.clone();
    let run = state
        .blocking(move || {
            runtime.submit_composed_turn(
                &p::VerifiedPrincipal(owner.0),
                &submission.workspace,
                submission.request,
                composer,
            )
        })
        .await?;
    Ok((StatusCode::ACCEPTED, Json(run)))
}

pub(super) async fn list_runs(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
) -> Result<Json<Vec<p::RunSummary>>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.list_runs(auth))
        .await
        .map(Json)
}

pub(super) async fn run_summary(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
) -> Result<Json<p::RunSummary>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.run_summary(p::RunId(run), auth))
        .await
        .map(Json)
}

pub(super) async fn run_pending(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
) -> Result<Json<p::RunPendingView>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.run_pending_view(p::RunId(run), auth))
        .await
        .map(Json)
}

#[derive(Debug, Serialize)]
pub(super) struct RunAnswerView {
    schema_version: p::SchemaVersion,
    run: p::RunId,
    answer: Option<String>,
}

pub(super) async fn run_answer(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
) -> Result<Json<RunAnswerView>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    let run = p::RunId(run);
    let answer = {
        let run = run.clone();
        state
            .blocking(move || gateway.answer_for_owner(run, auth))
            .await?
    };
    Ok(Json(RunAnswerView {
        schema_version: p::SchemaVersion(1),
        run,
        answer,
    }))
}

#[derive(Debug, Deserialize)]
pub(super) struct EventQuery {
    after: Option<u64>,
    live: Option<u8>,
    follow: Option<u8>,
}

pub(super) async fn run_events(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    Query(query): Query<EventQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let auth = state.authorize_bounded(&headers, false, &state.event_reads)?;
    let after = event_cursor(&run, query.after, &headers)?;
    let live = query.live == Some(1);
    if query.follow == Some(1) && live {
        return follow::open(state, p::RunId(run), after, auth).await;
    }
    let gateway = state.gateway.clone();
    let page = state
        .blocking(move || {
            gateway.event_page(
                p::EventCursor {
                    schema_version: p::SchemaVersion(1),
                    run: p::RunId(run),
                    after_stream_seq: after,
                },
                auth,
            )
        })
        .await?;
    let mut body = String::new();
    append_events(&mut body, &page)?;
    if live {
        let harness = state.runtime.harness();
        let id = page.run.clone();
        let preview = state.blocking(move || harness.public_preview(&id)).await?;
        append_preview(&mut body, &page.run, preview.as_deref());
    }
    Ok(event_response(body.into_response()))
}

fn append_events(body: &mut String, page: &p::EventPage) -> Result<(), ApiError> {
    for event in &page.events {
        let json = serde_json::to_string(event)
            .map_err(|_| ApiError::internal("event stream serialization failed"))?;
        body.push_str("id: ");
        body.push_str(&page.run.0);
        body.push('|');
        body.push_str(&event.stream_seq.to_string());
        body.push_str("\nevent: forme-event\ndata: ");
        body.push_str(&json);
        body.push_str("\n\n");
    }
    Ok(())
}

fn append_preview(body: &mut String, run: &p::RunId, preview: Option<&str>) {
    let frame = serde_json::json!({"schema_version":1, "run":run, "text":preview});
    body.push_str(&format!("event: forme-preview\ndata: {frame}\n\n"));
}

fn event_response(mut response: Response) -> Response {
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(super) async fn approvals(
    State(state): State<Arc<HttpState>>,
    Path(session): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Vec<p::PendingApproval>>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.pending_approvals(p::SessionId(session), auth))
        .await
        .map(Json)
}

pub(super) async fn adjust_run(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
    Json(change): Json<p::TurnAdjustment>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let auth = state.authorize(&headers, true)?;
    if change.run.0 != run || change.validate().is_err() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid turn adjustment",
        ));
    }
    let gateway = state.gateway.clone();
    let harness = state.runtime.harness();
    let command = change.command.clone();
    let status = state
        .blocking(move || {
            gateway.validate_owner_control(auth)?;
            harness.adjust_turn(change)
        })
        .await?;
    Ok(Json(serde_json::json!({
        "schema_version": 1, "run": run, "command": command, "state": status,
    })))
}

pub(super) async fn control_run(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
    Json(control): Json<p::RunControl>,
) -> Result<StatusCode, ApiError> {
    let auth = state.authorize(&headers, true)?;
    control
        .validate()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid run control"))?;
    if let p::RunControl::ResolveApproval(decision) = &control {
        if decision.approver != state.owner {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "approval principal does not match the authenticated owner",
            ));
        }
    }
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.control_run(p::RunId(run), control, auth))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn trace_view(
    State(state): State<Arc<HttpState>>,
    Path(run): Path<String>,
    headers: HeaderMap,
) -> Result<Json<p::TraceView>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.trace_view(p::RunId(run), auth))
        .await
        .map(Json)
}

pub(super) async fn list_jobs(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
) -> Result<Json<Vec<p::ScheduledJob>>, ApiError> {
    let auth = state.authorize(&headers, false)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.list_jobs(auth))
        .await
        .map(Json)
}

pub(super) async fn schedule_job(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    Json(command): Json<p::ScheduleCommand>,
) -> Result<(StatusCode, Json<p::IntentionId>), ApiError> {
    let auth = state.authorize(&headers, true)?;
    let gateway = state.gateway.clone();
    let intention = state
        .blocking(move || gateway.schedule_job(command, auth))
        .await?;
    Ok((StatusCode::ACCEPTED, Json(intention)))
}

pub(super) async fn cancel_job(
    State(state): State<Arc<HttpState>>,
    Path(intention): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let auth = state.authorize(&headers, true)?;
    let gateway = state.gateway.clone();
    state
        .blocking(move || gateway.cancel_job(p::IntentionId(intention), auth))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
