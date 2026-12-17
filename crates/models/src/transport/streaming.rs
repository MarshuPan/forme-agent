//! Public text in an in-flight user call is a revocable preview, never a result.
use super::*;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

const WIRE_LIMIT: u64 = 16 * 1024 * 1024;
const MAX_PREVIEW: usize = 256 * 1024;

type Listener = dyn Fn(bool) + Send + Sync;

#[derive(Clone, Default)]
pub struct LiveText(
    Arc<Mutex<String>>,
    Arc<Mutex<Vec<std::sync::Weak<Listener>>>>,
    Arc<tokio::sync::Notify>,
);

thread_local! {
    static ACTIVE: RefCell<Option<LiveText>> = RefCell::default();
}

pub(super) fn current() -> Option<LiveText> {
    ACTIVE.with_borrow(Clone::clone)
}

struct Scope(Option<LiveText>);
impl Drop for Scope {
    fn drop(&mut self) {
        if let Some(live) = ACTIVE.replace(self.0.take()) {
            live.clear();
        }
    }
}

impl LiveText {
    pub fn cancel(&self) {
        self.clear();
        self.2.notify_one();
    }
    pub(super) async fn cancelled(&self) {
        self.2.notified().await;
    }

    /// Listeners only wake readers. They receive no content or permission.
    pub fn subscribe(&self, listener: &Arc<Listener>) {
        if let Ok(mut list) = self.1.lock() {
            list.retain(|entry| entry.strong_count() > 0);
            list.push(Arc::downgrade(listener));
        }
    }

    pub fn notify(&self, events_changed: bool) {
        let Ok(list) = self.1.lock() else { return };
        let listeners: Vec<_> = list.iter().filter_map(std::sync::Weak::upgrade).collect();
        drop(list);
        for listener in listeners {
            listener(events_changed);
        }
    }

    pub fn during<T>(&self, public: bool, f: impl FnOnce() -> T) -> T {
        let _scope = Scope(ACTIVE.replace(public.then(|| self.clone())));
        f()
    }

    pub fn snapshot(&self) -> Option<String> {
        let value = self.0.lock().ok()?;
        (!value.is_empty()).then(|| value.clone())
    }

    fn clear(&self) {
        if let Ok(mut text) = self.0.lock() {
            text.clear();
        }
        self.notify(true);
    }

    fn append(&self, value: &str) {
        if let Ok(mut text) = self.0.lock() {
            if text.len() + value.len() <= MAX_PREVIEW {
                text.push_str(value);
                drop(text);
                self.notify(false);
            }
        }
    }
}

fn invalid() -> p::Error {
    p::Error("unknown: invalid or incomplete model stream".into())
}

#[derive(Default)]
struct Accumulator {
    text: String,
    tools: std::collections::BTreeMap<u64, (String, String, String)>,
    finish: Option<String>,
    usage: Value,
    done: bool,
    implicit_index: bool,
}

impl Accumulator {
    fn frame(&mut self, data: &str, live: &LiveText) -> p::Result<()> {
        if self.done {
            return Err(invalid());
        }
        if data.trim() == "[DONE]" {
            self.done = true;
            return Ok(());
        }
        let v: Value = serde_json::from_str(data).map_err(|_| invalid())?;
        if !v["error"].is_null() {
            return Err(invalid());
        }
        if v["usage"].is_object() {
            self.usage = v["usage"].clone();
        }
        let choices = v["choices"].as_array().ok_or_else(invalid)?;
        if choices.is_empty() {
            return Ok(());
        }
        let choice = &choices[0];
        if self.finish.is_some() || choices.len() != 1 || choice["index"].as_u64().unwrap_or(0) != 0
        {
            return Err(invalid());
        }
        let delta = &choice["delta"];
        if !delta["tool_calls"].is_null() {
            let calls = delta["tool_calls"].as_array().ok_or_else(invalid)?;
            if calls.len() > 4 {
                return Err(invalid());
            }
            let mut indices = std::collections::BTreeSet::new();
            for call in calls {
                let index = match call.get("index") {
                    None if calls.len() == 1 && self.tools.keys().all(|&i| i == 0) => {
                        self.implicit_index = true;
                        0
                    }
                    Some(value) => value.as_u64().filter(|x| *x < 4).ok_or_else(invalid)?,
                    _ => return Err(invalid()),
                };
                if !indices.insert(index)
                    || (index > 0 && self.implicit_index)
                    || call.get("type").is_some_and(|kind| kind != "function")
                {
                    return Err(invalid());
                }
                if self.tools.is_empty() {
                    live.clear();
                }
                let (id, tool, args) = self.tools.entry(index).or_default();
                for (target, field) in [
                    (id, &call["id"]),
                    (tool, &call["function"]["name"]),
                    (args, &call["function"]["arguments"]),
                ] {
                    if !field.is_null() {
                        target.push_str(field.as_str().ok_or_else(invalid)?);
                    }
                }
            }
        }
        if let Some(content) = delta["content"].as_str() {
            self.text.push_str(content);
            if self.tools.is_empty() {
                live.append(content);
            }
        }
        self.finish = choice["finish_reason"].as_str().map(String::from);
        Ok(())
    }

    fn result(self) -> p::Result<Value> {
        let reason = self.finish.ok_or_else(invalid)?;
        if !self.done || self.tools.is_empty() == (reason == "tool_calls") {
            return Err(invalid());
        }
        let message = if !self.tools.is_empty() {
            let mut calls = Vec::new();
            for (index, (id, name, args)) in self.tools {
                if index != calls.len() as u64 || name.trim().is_empty() || id.trim().is_empty() {
                    return Err(invalid());
                }
                calls.push(json!({"id":id,"function":{"name":name,"arguments":args}}));
            }
            json!({"tool_calls":calls})
        } else {
            json!({"content":self.text})
        };
        Ok(json!({"choices":[{"message":message,"finish_reason":reason}],"usage":self.usage}))
    }
}

pub(super) async fn decode(
    response: reqwest::Response,
    live: Option<&LiveText>,
) -> p::Result<Value> {
    use eventsource_stream::Eventsource;
    use futures_util::{stream, StreamExt};
    if response.content_length().is_some_and(|n| n > WIRE_LIMIT) {
        return Err(invalid());
    }
    let mut remaining = WIRE_LIMIT;
    let mut packets = response.bytes_stream().map(move |part| {
        let bytes = part.map_err(|_| invalid())?;
        remaining = remaining
            .checked_sub(bytes.len() as u64)
            .ok_or_else(invalid)?;
        Ok::<_, p::Error>(bytes)
    });
    let first = loop {
        let packet = packets.next().await.ok_or_else(invalid)??;
        if packet.iter().any(|c| !c.is_ascii_whitespace()) {
            break packet;
        }
    };
    if first.iter().find(|c| !c.is_ascii_whitespace()) == Some(&b'{') {
        let mut bytes = first.to_vec();
        while let Some(part) = packets.next().await {
            bytes.extend_from_slice(&part?)
        }
        return serde_json::from_slice(&bytes).map_err(|_| invalid());
    }
    let live = live.ok_or_else(invalid)?;
    let mut frames = stream::iter([Ok(first)]).chain(packets).eventsource();
    let mut state = Accumulator::default();
    while let Some(frame) = frames.next().await {
        state.frame(&frame.map_err(|_| invalid())?.data, live)?;
        if state.done {
            break;
        }
    }
    state.result()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interleaved_reads_are_ordered_and_require_distinct_complete_calls() {
        let accumulate = |ids: [&str; 2], op: &str, last: u64| {
            let mut state = Accumulator::default();
            let live = LiveText::default();
            for (index, id) in [(last, ids[1]), (0, ids[0])] {
                state.frame(
                    &json!({"choices":[{"delta":{"tool_calls":[{"id":id,"index":index,
                  "function":{"name":"read","arguments":"{\"File\":"}}]}}]})
                    .to_string(),
                    &live,
                )?;
            }
            for i in [0, last] {
                let part = json!({"operation":op,"path":format!("part-{i}"),"content":null})
                    .to_string()
                    + "}";
                state.frame(&json!({"choices":[{"delta":{"tool_calls":[{"index":i,"function":{"arguments":part}}]}}]}).to_string(),&live)?;
            }
            state.frame(
                r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
                &live,
            )?;
            state.frame("[DONE]", &live)?;
            parse_chat_response(state.result()?)
        };
        let ModelOutput::ReadBatch(calls) = accumulate(["a", "b"], "Read", 1).unwrap().output
        else {
            panic!()
        };
        assert_eq!(calls[0].call_id.0, "a");
        assert_eq!(calls[1].arguments["File"]["path"], "part-1");
        assert!(accumulate(["a", "a"], "Read", 1).is_err());
        assert!(accumulate(["a", "b"], "Write", 1).is_err());
        assert!(accumulate(["a", "b"], "Read", 2).is_err());
        assert!(accumulate(["a", "b"], "Read", 4).is_err());
    }

    #[test]
    fn partial_answers_and_incomplete_tool_proposals_never_become_final() {
        for reason in ["length", "content_filter", "tool_calls", "unknown"] {
            let value =
                json!({"choices":[{"finish_reason":reason,"message":{"content":"partial"}}]});
            assert!(parse_chat_response(value).is_err());
        }
        for invalid in ["{", "[]", "null", ""] {
            let value = json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[
                {"id":"i","function":{"name":"read","arguments":invalid}}
            ]}}]});
            assert!(parse_chat_response(value).is_err());
        }
    }

    #[test]
    fn tool_fragments_and_truncated_frames_are_not_public_answers() {
        let live = LiveText::default();
        let mut state = Accumulator::default();
        state
            .frame(r#"{"choices":[{"delta":{"content":"temporary"}}]}"#, &live)
            .unwrap();
        state.frame(r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tool1","function":{"name":"read","arguments":"{\"n\":"}}]}}]}"#,&live).unwrap();
        state.frame(r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"3}"}}]},"finish_reason":"tool_calls"}]}"#,&live).unwrap();
        state.frame("[DONE]", &live).unwrap();
        assert_eq!(live.snapshot(), None);
        let result = parse_chat_response(state.result().unwrap()).unwrap();
        assert!(matches!(result.output,ModelOutput::Tool(call) if call.arguments["n"]==3));
        let incomplete = Accumulator {
            text: "unfinished".into(),
            finish: Some("stop".into()),
            ..Default::default()
        };
        assert!(incomplete.result().is_err());
        assert_eq!(live.snapshot(), None);
    }
}
