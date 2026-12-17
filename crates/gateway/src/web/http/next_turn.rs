//! Short-lived Web drafts. There is no worker here and no background submission.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use forme_protocol as p;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{auth, sessions, WebError, WebState};
use crate::web::identity::AuthenticatedWebOwner;

const LIFETIME: Duration = Duration::from_secs(1800);
const MAX_PENDING: usize = 128;
const MAX_KEYS: usize = 4096;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Draft {
    schema_version: p::SchemaVersion,
    key: String,
    session: String,
    run: String,
    workspace: String,
    profile: String,
    revision: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    composer: Option<p::ComposerOptions>,
    text: String,
}

impl Draft {
    fn validate(&self, session: &str, key: &str) -> Result<(), WebError> {
        for id in [&self.session, &self.run, &self.key] {
            p::validate_product_id(id).map_err(|_| WebError::invalid())?;
        }
        if self.schema_version.0 != 1
            || self.composer.as_ref().is_some_and(|options| {
                options.schema_version.0 != 1
                    || !options.images.is_empty()
                    || options.vision_binding.is_some()
            })
            || !key.starts_with("queued:")
            || self.key != key
            || self.session != session
            || self.revision <= 0
            || self.text.trim().is_empty()
            || self.text.contains('\0')
            || self.text.chars().count() > 6000
            || self.profile.trim().is_empty()
            || self.workspace.trim().is_empty()
            || self.profile.len() > 256
            || self.workspace.len() > 256
        {
            return Err(WebError::invalid());
        }
        Ok(())
    }
}

struct Entry {
    draft: Draft,
    created: Instant,
    committed: bool,
}
type Binding = (String, String);
#[derive(Default)]
struct Inbox {
    pending: BTreeMap<Binding, Entry>,
    deleted: BTreeMap<String, Instant>,
}

impl Inbox {
    fn prune(&mut self, now: Instant) {
        self.pending
            .retain(|_, e| now.duration_since(e.created) < LIFETIME);
        self.deleted
            .retain(|_, at| now.duration_since(*at) < LIFETIME);
    }
    fn put(&mut self, binding: Binding, draft: Draft) -> Result<(), WebError> {
        if let Some(existing) = self.pending.get(&binding) {
            return if existing.draft == draft {
                Ok(())
            } else {
                Err(conflict())
            };
        }
        if self.deleted.contains_key(&draft.key)
            || self.pending.values().any(|e| e.draft.key == draft.key)
        {
            return Err(conflict());
        }
        if self.pending.len() >= MAX_PENDING || self.deleted.len() + self.pending.len() >= MAX_KEYS
        {
            return Err(crate::web::identity::AuthError::Busy.into());
        }
        self.pending.insert(
            binding,
            Entry {
                draft,
                created: Instant::now(),
                committed: false,
            },
        );
        Ok(())
    }
    fn withdraw(&mut self, binding: &Binding, key: &str) -> Result<(), WebError> {
        if self.deleted.contains_key(key) {
            return Ok(());
        }
        let item = self.pending.get(binding).ok_or_else(conflict)?;
        if item.draft.key != key || item.committed {
            return Err(conflict());
        }
        self.remove(binding);
        Ok(())
    }
    fn remove(&mut self, binding: &Binding) {
        if let Some(entry) = self.pending.remove(binding) {
            self.deleted.insert(entry.draft.key, Instant::now());
        }
    }
}

#[derive(Default)]
pub(super) struct NextTurns(Mutex<Inbox>);
fn conflict() -> WebError {
    WebError::new(
        StatusCode::CONFLICT,
        "QueueChanged",
        "排队状态已变化，请重新读取原会话",
    )
}
fn binding(owner: &AuthenticatedWebOwner, session: &str) -> Binding {
    (owner.core_binding().session_digest, session.to_owned())
}

impl NextTurns {
    fn inbox(&self) -> Result<std::sync::MutexGuard<'_, Inbox>, WebError> {
        let mut inbox = self
            .0
            .lock()
            .map_err(|_| crate::web::identity::AuthError::Unavailable)?;
        inbox.prune(Instant::now());
        Ok(inbox)
    }
    pub(super) fn forget(&self, digest: Option<&str>) {
        if let Ok(mut inbox) = self.0.lock() {
            inbox
                .pending
                .retain(|(login, _), _| digest.is_some_and(|d| login != d));
        }
    }
    pub(super) fn complete(&self, owner: &AuthenticatedWebOwner, request: &p::RunRequest) {
        let id = binding(owner, &request.session.0);
        if let Ok(mut inbox) = self.inbox() {
            if inbox.pending.get(&id).is_some_and(|e| {
                request
                    .idempotency_key
                    .as_ref()
                    .is_some_and(|k| k.0 == e.draft.key)
            }) {
                inbox.remove(&id);
            }
        }
    }
    pub(super) fn mark_bound(&self, owner: &AuthenticatedWebOwner, request: &p::RunRequest) {
        if let Ok(mut inbox) = self.inbox() {
            if let Some(entry) = inbox.pending.get_mut(&binding(owner, &request.session.0)) {
                if request
                    .idempotency_key
                    .as_ref()
                    .is_some_and(|k| k.0 == entry.draft.key)
                {
                    entry.committed = true;
                }
            }
        }
    }
}

pub(super) async fn read(
    State(state): State<Arc<WebState>>,
    Path(session): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, WebError> {
    let _gate = state.fence_gate().await;
    let owner = sessions::owner(&state, &headers, false).await?;
    let inbox = state.next_turns.inbox()?;
    let entry = inbox.pending.get(&binding(&owner, &session));
    Ok(Json(
        json!({"schema_version":1,"draft":entry.map(|e|&e.draft),
        "bound":entry.is_some_and(|e|e.committed)}),
    ))
}
pub(super) async fn save(
    State(state): State<Arc<WebState>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(draft): Json<Draft>,
) -> Result<Json<Value>, WebError> {
    let _gate = state.fence_gate().await;
    let owner = sessions::owner(&state, &headers, true).await?;
    draft.validate(&session, auth::key(&headers)?)?;
    let check = owner.clone();
    let item = draft.clone();
    state
        .blocking(false, move |identity| {
            identity.check_queued_predecessor(
                &check,
                &item.session,
                &item.run,
                &item.workspace,
                item.revision,
            )
        })
        .await?;
    let key = draft.key.clone();
    state
        .next_turns
        .inbox()?
        .put(binding(&owner, &session), draft)?;
    Ok(Json(json!({"schema_version":1,"key":key})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Withdraw {
    schema_version: p::SchemaVersion,
    key: String,
}
pub(super) async fn withdraw(
    State(state): State<Arc<WebState>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(cancel): Json<Withdraw>,
) -> Result<Json<Value>, WebError> {
    let _gate = state.fence_gate().await;
    let owner = sessions::owner(&state, &headers, true).await?;
    if cancel.schema_version.0 != 1 || auth::key(&headers)? != cancel.key {
        return Err(WebError::invalid());
    }
    state
        .next_turns
        .inbox()?
        .withdraw(&binding(&owner, &session), &cancel.key)?;
    Ok(Json(json!({"schema_version":1,"key":cancel.key})))
}

// Run only inside the existing Web-to-core authorization gate, including the
// transaction that binds the command. A later withdrawal cannot overtake it.
pub(super) async fn predecessor(
    state: &Arc<WebState>,
    owner: &AuthenticatedWebOwner,
    request: &p::RunRequest,
    profile: &p::AgentProfileRef,
    composer: Option<&p::ComposerOptions>,
) -> Result<Option<(String, String, i64)>, WebError> {
    let Some(key) = request
        .idempotency_key
        .as_ref()
        .filter(|key| key.0.starts_with("queued:"))
    else {
        return Ok(None);
    };
    let draft = {
        let inbox = state.next_turns.inbox()?;
        let Some(entry) = inbox
            .pending
            .get(&binding(owner, &request.session.0))
            .filter(|e| e.draft.key == key.0)
        else {
            // The identity transaction may return an existing receipt only.
            return Ok(None);
        };
        entry.draft.clone()
    };
    if draft.composer.as_ref() != composer
        || draft.text != request.input.0
        || draft.profile != request.agent_profile.0
        || &request.agent_profile != profile
    {
        return Err(conflict());
    }
    let client = state.core.clone().ok_or_else(WebError::invalid)?;
    let auth = owner.core_binding();
    let path = format!("/v1/runs/{}", draft.run);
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
        client.request(&auth, "GET", &path, &[])
    })
    .await
    .map_err(|_| crate::web::identity::AuthError::Unavailable)?
    .map_err(|_| crate::web::identity::AuthError::Unavailable)?;
    if response.status != 200 {
        return Err(conflict());
    }
    let run: p::RunSummary = serde_json::from_slice(&response.body).map_err(|_| conflict())?;
    if run.schema_version.0 != 1
        || run.run.0 != draft.run
        || run.session.0 != draft.session
        || run.source != p::Source::UserTurn
        || run.status != p::RunStatus::Complete
        || run.workspace.as_ref().map(|w| &w.0) != Some(&draft.workspace)
    {
        return Err(conflict());
    }
    Ok(Some((draft.run, draft.workspace, draft.revision)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(key: &str) -> Draft {
        Draft {
            schema_version: p::SchemaVersion(1),
            session: "session:a".into(),
            key: key.into(),
            revision: 12,
            composer: None,
            run: "run:a".into(),
            workspace: "test".into(),
            profile: "agent".into(),
            text: "next".into(),
        }
    }

    #[test]
    fn logout_and_timeout_forget_only_eligible_drafts() {
        let store = NextTurns::default();
        let one = ("first".to_string(), "session:a".to_string());
        let two = ("second".to_string(), "session:a".to_string());
        {
            let mut inbox = store.inbox().unwrap();
            inbox.put(one.clone(), next("queued:a")).unwrap();
            inbox.put(two.clone(), next("queued:b")).unwrap();
        }
        store.forget(Some("first"));
        let mut inbox = store.inbox().unwrap();
        assert!(!inbox.pending.contains_key(&one));
        assert!(inbox.pending.contains_key(&two));
        inbox.prune(Instant::now() + LIFETIME);
        assert!(inbox.pending.is_empty());
    }

    #[test]
    fn a_bound_operation_is_never_withdrawn_or_replaced() {
        let mut inbox = Inbox::default();
        let scope = ("first".to_string(), "session:a".to_string());
        inbox.put(scope.clone(), next("queued:a")).unwrap();
        inbox.pending.get_mut(&scope).unwrap().committed = true;
        assert!(inbox.withdraw(&scope, "queued:a").is_err());
        assert!(inbox.put(scope.clone(), next("queued:b")).is_err());
        assert!(inbox.pending[&scope].committed);
        inbox.remove(&scope);
        assert!(inbox.put(scope, next("queued:a")).is_err());
    }
}
