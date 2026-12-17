//! Bounded, backpressured pass-through for authenticated live run output.
use super::*;
use crate::web::core::CoreBridgeClient;
use crate::web::identity::AuthenticatedWebOwner;
use futures_util::StreamExt;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Default)]
pub(in crate::web::http) struct StreamSlots(Mutex<Vec<String>>);
struct Slot(Arc<StreamSlots>, String);

impl Slot {
    fn acquire(slots: Arc<StreamSlots>, session: String) -> Result<Self, WebError> {
        let mut active = slots.0.lock().map_err(|_| unavailable())?;
        if active.len() >= 12 || active.iter().filter(|s| **s == session).count() >= 3 {
            return Err(WebError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "StreamLimit",
                "当前实时连接较多，请稍后重试",
            ));
        }
        active.push(session.clone());
        drop(active);
        Ok(Self(slots, session))
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0 .0.lock() {
            if let Some(index) = active.iter().position(|s| *s == self.1) {
                active.swap_remove(index);
            }
        }
    }
}

fn unavailable() -> WebError {
    WebError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "StreamUnavailable",
        "实时连接中断，请重新读取对话",
    )
}

pub(super) async fn open(
    state: Arc<WebState>,
    client: Arc<CoreBridgeClient>,
    owner: AuthenticatedWebOwner,
    path: String,
) -> Result<Response, WebError> {
    let binding = owner.core_binding();
    let slot = Slot::acquire(state.stream_slots.clone(), binding.session_digest.clone())?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
    let upstream = tokio::time::timeout(Duration::from_secs(5), client.follow(&binding, &path))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    if upstream.status() == StatusCode::TOO_MANY_REQUESTS {
        return Err(WebError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "StreamLimit",
            "请稍后重新读取对话",
        ));
    }
    if upstream.status() != StatusCode::OK
        || upstream
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            != Some("text/event-stream; charset=utf-8")
    {
        return Err(unavailable());
    }
    let input = axum::body::Body::new(upstream.into_body()).into_data_stream();
    let stream = futures_util::stream::try_unfold(
        (input, state, owner, slot, 0usize),
        move |(mut input, state, owner, slot, used)| async move {
            let invalid = || std::io::Error::other("subscription closed");
            let Some(bytes) = tokio::time::timeout_at(deadline, input.next())
                .await
                .map_err(|_| invalid())?
            else {
                return Ok::<_, std::io::Error>(None);
            };
            let bytes = bytes.map_err(|_| invalid())?;
            let used = used.saturating_add(bytes.len());
            if used > 16 * 1024 * 1024 {
                return Err(invalid());
            }
            // No gate while waiting on the model or browser. Check the original
            // login again before releasing each block, without extending its TTL.
            let _gate = state.fence_gate().await;
            let check = owner.clone();
            state
                .blocking(false, move |identity| identity.check_stream_owner(&check))
                .await
                .map_err(|_| invalid())?;
            if tokio::time::Instant::now() >= deadline {
                return Err(invalid());
            }
            Ok(Some((bytes, (input, state, owner, slot, used))))
        },
    );
    let mut response = axum::body::Body::from_stream(stream).into_response();
    response.headers_mut().insert(
        "content-type",
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    response
        .headers_mut()
        .insert("x-forme-stream", HeaderValue::from_static("1"));
    Ok(response)
}
