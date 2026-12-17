use super::*;
use serde_json::{json, Value};

// This executable doubles as a fixed, noninteractive test child. Only the
// parent test prepares the private directory with the probe file.
#[test]
fn terminal_child() {
    if !std::path::Path::new("forme-terminal-test.probe").is_file() {
        return;
    }
    std::fs::write("child.pid", std::process::id().to_string()).unwrap();
    println!("phase-one-ready");
    std::io::stdout().flush().unwrap();
    for _ in 0..300 {
        if std::path::Path::new("release.probe").is_file() {
            println!("phase-two-complete");
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("parent did not release the terminal test");
}

pub(super) fn configure(fixture: &mut Fixture) -> PathBuf {
    let cwd = fixture.root.join("terminal");
    std::fs::create_dir(&cwd).unwrap();
    std::fs::write(cwd.join("forme-terminal-test.probe"), b"").unwrap();
    let program = std::env::current_exe().unwrap();
    fixture.config.capabilities.pty.enabled = true;
    fixture.config.capabilities.pty.allowed_roots = vec![cwd.clone()];
    fixture.config.capabilities.pty.allowed_programs = vec![program.clone()];
    fixture.config.models[0].tool_use = true;
    fixture.config.models[0].tool_schema_versions = vec![1];
    *fixture.terminal.lock().unwrap() = Some(p::PtyActionSpec {
        schema_version: p::SchemaVersion(1),
        program: program.to_string_lossy().into_owned(),
        args: vec![
            "--exact".into(),
            "server::lifecycle_tests::terminal::terminal_child".into(),
            "--nocapture".into(),
        ],
        cwd: cwd.to_string_lossy().into_owned(),
        cols: 100,
        rows: 25,
        input: None,
        environment: Vec::new(),
    });
    cwd
}

pub(super) fn propose(payload: &Value, spec: p::PtyActionSpec) -> String {
    let tools = payload["tools"].as_array().expect("registered tools");
    let Some(tool) = tools
        .iter()
        .find(|t| t["function"]["parameters"]["properties"]["Pty"].is_object())
    else {
        return json!({"error":{"message":"missing registered PTY schema"}}).to_string();
    };
    json!({"choices":[{"message":{"tool_calls":[{"id":"owner-pty","type":"function","function":{
        "name":tool["function"]["name"],"arguments":serde_json::to_string(&p::ActionParameters::Pty(spec)).unwrap()
    }}]},"finish_reason":"tool_calls"}]}).to_string()
}

fn output(trace: &[p::Event]) -> String {
    trace
        .iter()
        .filter_map(|e| match &e.payload {
            p::EventPayload::ActionOutputDelta(d) => Some(d.delta.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn approved_terminal_outputs_before_exit() {
    exercise(false).await;
}
#[tokio::test]
async fn approved_terminal_stops_without_continuation() {
    exercise(true).await;
}

async fn exercise(cancel: bool) {
    let mut fixture = Fixture::new();
    let cwd = configure(&mut fixture);
    let runtime = fixture.build();
    let (server, stop, ready) = start(&fixture, runtime.clone(), Duration::from_secs(5));
    let run = submit(ready.await.unwrap()).await;
    fixture.release.send(()).unwrap();
    let waiting = turn_actions::await_result(&runtime, &run).await;
    assert!(
        waiting
            .iter()
            .any(|e| e.kind == p::EventKind::ApprovalRequested),
        "{:?}",
        waiting
            .iter()
            .rev()
            .take(6)
            .map(|e| &e.payload)
            .collect::<Vec<_>>()
    );
    assert!(!cwd.join("child.pid").exists());
    let harness = runtime.harness();
    let session = p::SessionId("session:lifecycle".into());
    let approvals = harness.pending_approvals(session).unwrap();
    let original = &approvals[0];
    let decision = p::ApprovalDecision {
        schema_version: p::SchemaVersion(1),
        approval_id: original.approval_id.clone(),
        outcome: p::ApprovalOutcome::Granted,
        approver: fixture.gateway_config().owner,
        bound_plan_digest: original.plan_digest.clone(),
        normalized_action_digest: original.normalized_action_digest.clone(),
        affected_resources: original.affected_resources.clone(),
        policy_version: original.policy_version,
        tool_schema_version: original.tool_schema_version,
        nonce: p::Nonce("terminal-once".into()),
        use_by: original.expires_at,
    };
    let id = run.clone();
    let approval = tokio::task::spawn_blocking(move || {
        GatewayControl::control(
            harness.as_ref(),
            id,
            p::RunControl::ResolveApproval(decision),
        )
    });
    let start = std::time::Instant::now();
    let mut child_ready = None;
    loop {
        let current = events(&runtime, &run);
        if child_ready.is_none() && cwd.join("child.pid").is_file() {
            child_ready = Some(start.elapsed());
        }
        if output(&current).contains("phase-one-ready") {
            eprintln!(
                "PTY marker {child_ready:?}, initial text at {:?}",
                start.elapsed()
            );
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(25)
                && !current.iter().any(|e| matches!(
                    e.kind,
                    p::EventKind::ActionFailed
                        | p::EventKind::ActionCancelled
                        | p::EventKind::RunFailed
                        | p::EventKind::RunAborted
                )),
            "PTY marker {child_ready:?}: {:?}",
            current
                .iter()
                .rev()
                .take(6)
                .map(|e| &e.payload)
                .collect::<Vec<_>>()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(cwd.join("child.pid").is_file());
    if cancel {
        GatewayControl::control(
            runtime.harness().as_ref(),
            run.clone(),
            p::RunControl::Cancel(p::CancelRequest {
                schema_version: p::SchemaVersion(1),
                reason: p::ReasonRef("owner-stop".into()),
            }),
        )
        .unwrap();
    } else {
        fixture.release.send(()).unwrap();
        std::fs::write(cwd.join("release.probe"), b"").unwrap();
    }
    tokio::time::timeout(Duration::from_secs(8), approval)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let trace = tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            let list = events(&runtime, &run);
            if list.iter().any(|e| {
                matches!(
                    e.kind,
                    p::EventKind::RunComplete | p::EventKind::RunFailed | p::EventKind::RunAborted
                )
            }) {
                return list;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let index = |kind| {
        trace
            .iter()
            .position(|e| e.kind == kind)
            .unwrap_or_else(|| {
                panic!(
                    "missing {kind:?} in {:?}",
                    trace.iter().map(|e| e.kind).collect::<Vec<_>>()
                )
            })
    };
    assert!(index(p::EventKind::ApprovalResolved) < index(p::EventKind::ActionStarted));
    assert!(index(p::EventKind::ActionStarted) < index(p::EventKind::ActionOutputDelta));
    let end = if cancel {
        p::EventKind::ActionCancelled
    } else {
        p::EventKind::ActionCompleted
    };
    assert!(index(p::EventKind::ActionOutputDelta) < index(end));
    assert!(
        index(end)
            < index(if cancel {
                p::EventKind::RunAborted
            } else {
                p::EventKind::RunComplete
            })
    );
    assert!(!trace[index(end)..]
        .iter()
        .any(|e| e.kind == p::EventKind::ActionOutputDelta));
    assert_eq!(
        trace
            .iter()
            .filter(|e| e.kind == p::EventKind::ActionStarted)
            .count(),
        1
    );
    assert_eq!(output(&trace).contains("phase-two-complete"), !cancel);
    assert_eq!(
        fixture.calls.load(Ordering::SeqCst),
        if cancel { 1 } else { 2 }
    );
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
}
