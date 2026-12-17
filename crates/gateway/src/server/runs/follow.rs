//! Live transport only. A reconnect always starts with a fresh preview and a
//! contiguous page of committed events after the reader's own cursor.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::{Notify, OwnedSemaphorePermit};
use tokio::time::{timeout_at, Instant as Clock};

struct Subscription {
    state: Arc<HttpState>,
    auth: AuthContext,
    run: p::RunId,
    after: u64,
    previous: Option<String>,
    wake: Arc<Notify>,
    dirty: Arc<AtomicBool>,
    _listener: Arc<dyn Fn(bool) + Send + Sync>,
    _slot: OwnedSemaphorePermit,
    deadline: Clock,
    finished: bool,
}

impl Subscription {
    async fn update(&mut self, initial: bool, refresh: bool) -> Result<String, ApiError> {
        let mut body = String::new();
        if self.dirty.swap(false, Ordering::AcqRel) || refresh {
            let gateway = self.state.gateway.clone();
            let cursor = p::EventCursor {
                schema_version: p::SchemaVersion(1),
                run: self.run.clone(),
                after_stream_seq: self.after,
            };
            let auth = self.auth.clone();
            let page = self
                .state
                .blocking(move || gateway.event_page(cursor, auth))
                .await?;
            append_events(&mut body, &page)?;
            self.after = page.snapshot_upper_bound;
            self.finished = page.events.iter().any(|event| {
                matches!(
                    event.payload,
                    p::EventPayload::RunFailed(_)
                        | p::EventPayload::RunAborted(_)
                        | p::EventPayload::RunComplete(_)
                        | p::EventPayload::RunLimited(_)
                )
            });
        }
        let harness = self.state.runtime.harness();
        let id = self.run.clone();
        let preview = if self.finished {
            None
        } else {
            self.state
                .blocking(move || harness.public_preview(&id))
                .await?
        };
        if initial || self.previous != preview {
            if let (Some(old), Some(new)) = (&self.previous, &preview) {
                if let Some(delta) = new.strip_prefix(old) {
                    let frame =
                        serde_json::json!({"schema_version":1,"run":self.run,"delta":delta});
                    body.push_str(&format!("event: forme-text\ndata: {frame}\n\n"));
                } else {
                    append_preview(&mut body, &self.run, Some(new));
                }
            } else {
                append_preview(&mut body, &self.run, preview.as_deref());
            }
            self.previous = preview;
        }
        Ok(body)
    }

    async fn next(&mut self) -> Option<String> {
        while !self.finished && Clock::now() < self.deadline {
            let heartbeat = timeout_at(
                self.deadline.min(Clock::now() + Duration::from_secs(2)),
                self.wake.notified(),
            )
            .await
            .is_err();
            if !heartbeat {
                // Coalesce bursts without queuing model content behind a slow reader.
                tokio::time::sleep(Duration::from_millis(32)).await;
            }
            if Clock::now() >= self.deadline {
                break;
            }
            let update = self.update(false, heartbeat).await.ok()?;
            if !update.is_empty() {
                return Some(update);
            }
            if heartbeat {
                return Some(": keep-alive\n\n".to_owned());
            }
        }
        None
    }
}

pub(super) async fn open(
    state: Arc<HttpState>,
    run: p::RunId,
    after: u64,
    auth: AuthContext,
) -> Result<Response, ApiError> {
    let slot = state
        .subscriptions
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::new(StatusCode::TOO_MANY_REQUESTS, "run stream capacity reached"))?;
    let wake = Arc::new(Notify::new());
    let dirty = Arc::new(AtomicBool::new(true));
    let listener: Arc<dyn Fn(bool) + Send + Sync> = {
        let wake = wake.clone();
        let dirty = dirty.clone();
        Arc::new(move |changed| {
            if changed {
                dirty.store(true, Ordering::Release);
            }
            wake.notify_one();
        })
    };
    let harness = state.runtime.harness();
    let id = run.clone();
    let observer = listener.clone();
    state
        .blocking(move || harness.observe_public_output(&id, &observer))
        .await?;
    let mut sub = Subscription {
        state,
        auth,
        run,
        after,
        previous: None,
        wake,
        dirty,
        _listener: listener,
        _slot: slot,
        deadline: Clock::now() + Duration::from_secs(20),
        finished: false,
    };
    let first = sub.update(true, true).await?;
    let frames =
        futures_util::stream::unfold((sub, Some(first)), |(mut sub, initial)| async move {
            let frame = match initial {
                Some(first) => first,
                None => sub.next().await?,
            };
            Some((Ok::<_, std::convert::Infallible>(frame), (sub, None)))
        });
    Ok(event_response(
        axum::body::Body::from_stream(frames).into_response(),
    ))
}
