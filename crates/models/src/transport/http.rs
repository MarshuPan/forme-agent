//! The synchronous provider contract is shared by CLI, Web, and scheduler.
use super::*;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::runtime::{Builder, Runtime};

fn unavailable() -> p::Error {
    p::Error("unknown: model HTTP client unavailable".into())
}

pub(super) fn client(
    proxy: Option<&ModelHttpProxy>,
    timeout: p::DurationMs,
) -> p::Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_millis(timeout.0))
        .pool_max_idle_per_host(4);
    if let Some(proxy) = proxy {
        builder = builder.proxy(reqwest::Proxy::all(proxy.as_str()).map_err(|_| unavailable())?);
    }
    builder.build().map_err(|_| unavailable())
}

fn runtime() -> p::Result<&'static Runtime> {
    static IO: OnceLock<Option<Runtime>> = OnceLock::new();
    IO.get_or_init(|| {
        Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("forme-model-io")
            .enable_all()
            .build()
            .ok()
    })
    .as_ref()
    .ok_or_else(unavailable)
}

impl ChatCompletionsProvider {
    pub(super) fn send_request(
        &self,
        request: &ModelRequest,
        live: Option<LiveText>,
    ) -> p::Result<ModelResponse> {
        let mut body = self.request_json(request);
        if live.is_some() {
            body["stream"] = json!(true);
            body["stream_options"] = json!({"include_usage":true});
        }
        let bytes = serde_json::to_vec(&body).map_err(|_| unavailable())?;
        let operation = async {
            let response = self
                .client
                .post(self.profile.base_url.endpoint())
                .bearer_auth(self.credential.expose())
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(bytes)
                .send()
                .await
                .map_err(|err| {
                    let category = if err.is_connect() && !err.is_timeout() {
                        "retryable"
                    } else {
                        "unknown"
                    };
                    p::Error(format!("{category}: model HTTP transport failed"))
                })?;
            let status = response.status().as_u16();
            if !response.status().is_success() {
                let category = if matches!(status, 429 | 502 | 503) {
                    "retryable"
                } else {
                    "unknown"
                };
                return Err(p::Error(format!(
                    "{category}: model HTTP attempt failed (http_status={status})"
                )));
            }
            let response = parse_chat_response(streaming::decode(response, live.as_ref()).await?)?;
            if let ModelOutput::ReadBatch(calls) = &response.output {
                if body["parallel_tool_calls"] != true
                    || calls.iter().any(|call| {
                        !request.tools.iter().any(|t| {
                            t.name == call.tool.0 && t.parameters["properties"]["File"].is_object()
                        }) || request.messages.iter().any(|m| {
                            matches!(&m.tool_exchange,
                        Some(ModelToolExchange::Call{ call_id, .. }) if call_id == &call.call_id)
                        })
                    })
                {
                    return Err(p::Error("unsolicited or repeated model read batch".into()));
                }
            }
            Ok(response)
        };
        let call = || {
            runtime()?.block_on(async {
            if let Some(preview) = live.as_ref() {
                tokio::select! {
                    biased;
                    _ = preview.cancelled() => Err(p::Error("unknown: generation cancelled".into())),
                    result = operation => result,
                }
            } else {
                operation.await
            }
        })
        };
        if tokio::runtime::Handle::try_current().is_ok() {
            std::thread::scope(|s| s.spawn(call).join().map_err(|_| unavailable())?)
        } else {
            call()
        }
    }
}
