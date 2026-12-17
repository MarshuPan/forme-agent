//! Durable conversation metadata in the independent Web identity store.
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::Json;
use forme_protocol as p;

use super::{auth, security, WebError, WebState};
use crate::web::identity::{WebIdentityService, WebRequestBinding};

use crate::web::identity::preferences::{PreferenceCommand, Preferences};

async fn read_preferences(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
) -> Result<Json<Preferences>, WebError> {
    let authenticated = owner(&state, &headers, false).await?;
    state
        .blocking(false, move |db| db.preferences(&authenticated, None))
        .await
        .map(Json)
}

async fn save_preferences(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
    Json(command): Json<PreferenceCommand>,
) -> Result<Json<Preferences>, WebError> {
    let authenticated = owner(&state, &headers, true).await?;
    if auth::key(&headers)? != command.command {
        return Err(WebError::invalid());
    }
    state
        .blocking(false, move |db| {
            db.preferences(&authenticated, Some(command))
        })
        .await
        .map(Json)
}

pub(super) fn routes() -> axum::Router<Arc<WebState>> {
    use axum::routing::{get, put};
    axum::Router::new()
        .route(
            "/api/v1/workbench/preferences",
            get(read_preferences).put(save_preferences),
        )
        .route("/api/v1/sessions", get(list).post(create))
        .route("/api/v1/sessions/{session}", put(update))
        .route(
            "/api/v1/sessions/{session}/next",
            get(super::next_turn::read)
                .put(super::next_turn::save)
                .post(super::next_turn::withdraw),
        )
        .route(
            "/api/v1/workbench/assignments",
            get(assignments).post(create_assignment),
        )
        .route("/api/v1/workbench/goals", get(goals).put(save_goal))
}

fn cookie(headers: &HeaderMap) -> Result<crate::web::identity::SensitiveCookie, WebError> {
    security::cookie(headers, security::SESSION_COOKIE)?
        .ok_or_else(|| crate::web::identity::AuthError::Unauthenticated.into())
}

pub(super) async fn owner(
    state: &Arc<WebState>,
    headers: &HeaderMap,
    mutation: bool,
) -> Result<crate::web::identity::AuthenticatedWebOwner, WebError> {
    let cookie = cookie(headers)?;
    let binding = if mutation {
        auth::mutation(headers)?
    } else {
        WebRequestBinding {
            mutation: false,
            csrf: None,
        }
    };
    state
        .blocking(false, move |identity| {
            identity.authenticate(&cookie, binding)
        })
        .await
}

pub(super) async fn list(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
) -> Result<Json<p::WorkbenchSessionList>, WebError> {
    let authenticated = owner(&state, &headers, false).await?;
    let value = state
        .blocking(false, move |identity| {
            identity.list_workbench_sessions(&authenticated)
        })
        .await?;
    Ok(Json(value))
}

pub(super) async fn create(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
    Json(command): Json<p::WorkbenchSessionCreate>,
) -> Result<Json<p::WorkbenchSessionRecord>, WebError> {
    let authenticated = owner(&state, &headers, true).await?;
    let value = state
        .blocking(false, move |identity| {
            identity.create_workbench_session(&authenticated, command)
        })
        .await?;
    Ok(Json(value))
}

pub(super) async fn update(
    State(state): State<Arc<WebState>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(command): Json<p::WorkbenchSessionUpdate>,
) -> Result<Json<p::WorkbenchSessionRecord>, WebError> {
    if command.session.0 != session {
        return Err(WebError::invalid());
    }
    let authenticated = owner(&state, &headers, true).await?;
    let value = state
        .blocking(false, move |identity| {
            identity.update_workbench_session(&authenticated, command)
        })
        .await?;
    Ok(Json(value))
}

pub(super) async fn goals(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
) -> Result<Json<p::WorkbenchGoalList>, WebError> {
    let authenticated = owner(&state, &headers, false).await?;
    state
        .blocking(false, move |identity| {
            identity.workbench_goals(&authenticated)
        })
        .await
        .map(Json)
}

pub(super) async fn save_goal(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
    Json(command): Json<p::WorkbenchGoalCommand>,
) -> Result<Json<p::WorkbenchGoalReceipt>, WebError> {
    let authenticated = owner(&state, &headers, true).await?;
    if auth::key(&headers)? != command.command.0 || !command.valid() {
        return Err(WebError::invalid());
    }
    state
        .blocking(false, move |identity| {
            identity.save_workbench_goal(&authenticated, command)
        })
        .await
        .map(Json)
}

pub(super) async fn assignments(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
) -> Result<Json<p::WorkbenchAssignmentList>, WebError> {
    let authenticated = owner(&state, &headers, false).await?;
    state
        .blocking(false, move |identity| identity.assignments(&authenticated))
        .await
        .map(Json)
}

pub(super) async fn create_assignment(
    State(state): State<Arc<WebState>>,
    headers: HeaderMap,
    Json(command): Json<p::WorkbenchAssignmentCreate>,
) -> Result<Json<p::WorkbenchSessionRecord>, WebError> {
    let authenticated = owner(&state, &headers, true).await?;
    if auth::key(&headers)? != command.session.command.0 {
        return Err(WebError::invalid());
    }
    state
        .blocking(false, move |identity| {
            identity.create_assignment(&authenticated, command)
        })
        .await
        .map(Json)
}

pub(super) fn _response_marker(_: Response) {}
