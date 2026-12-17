use super::*;
use serde_json::{json, Value};

pub(super) fn read_proposals(payload: &Value, paths: &[PathBuf]) -> String {
    let tool = payload["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["function"]["parameters"]["properties"]["File"].is_object())
        .unwrap();
    let calls = paths
        .iter()
        .enumerate()
        .map(|(id, path)| {
            let args = p::ActionParameters::File {
                operation: p::FileOperation::Read,
                path: path.to_str().unwrap().into(),
                content: None,
            };
            json!({"id":format!("file-{id}"),"type":"function","function":{
            "name":tool["function"]["name"],"arguments":serde_json::to_string(&args).unwrap()}})
        })
        .collect::<Vec<_>>();
    json!({"choices":[{"message":{"tool_calls":calls},"finish_reason":"tool_calls"}]}).to_string()
}

fn configure(fixture: &mut Fixture, outside: bool) {
    let root = fixture.root.join("workspace");
    std::fs::create_dir(&root).unwrap();
    fixture.config.capabilities.file.read_batch = true;
    fixture.config.capabilities.file.enabled = true;
    fixture.config.capabilities.file.roots = vec![root.to_str().unwrap().into()];
    fixture.config.models[0].tool_use = true;
    fixture.config.models[0].tool_schema_versions = vec![1];
    for id in 0..3 {
        let dir = if id == 2 && outside {
            &fixture.root
        } else {
            &root
        };
        let path = dir.join(format!("part-{id}.txt"));
        std::fs::write(&path, format!("value-{id}")).unwrap();
        fixture.read_paths.lock().unwrap().push(path);
    }
}

pub(super) async fn await_result(runtime: &ProductionRuntime, run: &p::RunId) -> Vec<p::Event> {
    tokio::time::timeout(Duration::from_secs(7), async {
        loop {
            let list = events(runtime, run);
            if list.iter().any(|e| {
                matches!(
                    e.kind,
                    p::EventKind::RunComplete
                        | p::EventKind::RunLimited
                        | p::EventKind::RunFailed
                        | p::EventKind::RunAborted
                        | p::EventKind::RunWaiting
                )
            }) {
                return list;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn registered_reads_keep_one_proposal_and_ordered_results() {
    let mut fixture = Fixture::new();
    configure(&mut fixture, false);
    let runtime = fixture.build();
    let (server, stop, ready) = start(&fixture, runtime.clone(), Duration::from_secs(3));
    let run = submit(ready.await.unwrap()).await;
    fixture.release.send(()).unwrap();
    fixture.release.send(()).unwrap();
    let list = await_result(&runtime, &run).await;
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
    assert_eq!(
        list.iter()
            .filter(|e| e.kind == p::EventKind::ActionPlanned)
            .count(),
        3,
        "{:?}",
        list.iter().map(|e| &e.payload).collect::<Vec<_>>()
    );
    assert!(list.windows(2).all(|p| p[0].stream_seq < p[1].stream_seq));
    assert!(list.iter().any(|e| e.kind == p::EventKind::RunComplete));
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0]["parallel_tool_calls"], true);
    let messages = requests[1]["messages"].as_array().unwrap();
    let group = messages
        .iter()
        .position(|m| m["tool_calls"].is_array())
        .unwrap();
    for i in 0..3 {
        assert_eq!(messages[group]["tool_calls"][i]["id"], format!("file-{i}"));
        let reply = &messages[group + i + 1];
        assert_eq!(reply["tool_call_id"], format!("file-{i}"));
        assert!(
            reply["content"]
                .as_str()
                .unwrap()
                .contains(&format!("value-{i}")),
            "{reply}"
        );
    }
}

#[tokio::test]
async fn unapproved_last_read_blocks_entire_batch() {
    let mut fixture = Fixture::new();
    configure(&mut fixture, true);
    let runtime = fixture.build();
    let (server, stop, ready) = start(&fixture, runtime.clone(), Duration::from_secs(3));
    let run = submit(ready.await.unwrap()).await;
    fixture.release.send(()).unwrap();
    let list = await_result(&runtime, &run).await;
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
    assert!(list.iter().all(|e| e.kind != p::EventKind::ActionPlanned));
    assert_eq!(fixture.calls.load(Ordering::SeqCst), 1);
}

async fn change(address: SocketAddr, run: &p::RunId, body: Value, owner: bool) -> String {
    let path = format!("/v1/runs/{}/adjust", run.0);
    tokio::task::spawn_blocking(move ||{
        let token=if owner{TOKEN}else{"invalid"};
        let body=body.to_string();
        let mut stream=TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        write!(stream,"POST {path} HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {token}\r\nOrigin: http://{address}\r\nx-forme-csrf: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        let mut reply=String::new();
        stream.read_to_string(&mut reply).unwrap();
        reply
    }).await.unwrap()
}

#[tokio::test]
async fn owner_supersedes_unexecuted_proposals_once() {
    let mut fixture = Fixture::new();
    configure(&mut fixture, false);
    let runtime = fixture.build();
    let (server, stop, ready) = start(&fixture, runtime.clone(), Duration::from_secs(3));
    let address = ready.await.unwrap();
    let run = submit(address).await;
    fixture.wait_for_model().await;
    let cursor = events(&runtime, &run).last().unwrap().stream_seq;
    let command = json!({"schema_version":1,"command":"change:one","run":run,"session":"session:lifecycle","after":cursor,"text":"instead return a short description"});
    assert!(!change(address, &run, command.clone(), false)
        .await
        .contains("200 OK"));
    for (field, bad) in [
        ("session", json!("other")),
        ("run", json!("other")),
        ("after", json!(cursor + 5)),
    ] {
        let mut forged = command.clone();
        forged[field] = bad;
        assert!(!change(address, &run, forged, true).await.contains("200 OK"));
    }
    for _ in 0..2 {
        let response = change(address, &run, command.clone(), true).await;
        assert!(response.contains("\"state\":\"accepted\""), "{response}");
    }
    let mut conflict = command.clone();
    conflict["text"] = json!("different");
    assert!(!change(address, &run, conflict, true)
        .await
        .contains("200 OK"));
    fixture.release.send(()).unwrap();
    fixture.release.send(()).unwrap();
    let list = await_result(&runtime, &run).await;
    assert!(change(address, &run, command, true)
        .await
        .contains("\"state\":\"applied\""));
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
    assert!(list.iter().all(|e| e.kind != p::EventKind::ActionPlanned));
    assert_eq!(
        list.iter()
            .filter(|e| e.kind == p::EventKind::CommunicationEventReceived)
            .count(),
        2
    );
    assert!(list.iter().any(|e| e.kind == p::EventKind::RunComplete));
    assert!(!serde_json::to_string(&list)
        .unwrap()
        .contains("instead return"));
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    let messages = requests[1]["messages"].as_array().unwrap();
    assert!(messages.iter().all(|m| m["tool_calls"].is_null()));
    assert!(messages.last().unwrap()["content"]
        .as_str()
        .unwrap()
        .contains("instead return"));
}
