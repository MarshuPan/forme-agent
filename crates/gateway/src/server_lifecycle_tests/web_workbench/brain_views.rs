//! Actual authenticated Web -> signed bridge -> production brain boundaries.
use super::*;

pub(super) async fn verify_live(
    web_address: SocketAddr,
    cookie: &str,
    run: &p::RunId,
    release: std::sync::mpsc::Sender<()>,
) -> TcpStream {
    let live_path = format!("/api/v1/brain/runs/{}/events?after=0&live=1", run.0);
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let page = request(
                web_address,
                "GET",
                &live_path,
                vec![("Cookie", cookie.to_owned())],
                String::new(),
            )
            .await;
            assert_eq!(page.status, 200, "{}", page.body);
            assert!(page.body.contains("event: forme-preview"));
            assert!(!page.body.contains("private"));
            if page.body.contains("\"text\":\"drained-\"") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    // The fixture still holds the model's final response. Verify the browser
    // receives the preview through the signed bridge without waiting for EOF.
    let cookie = cookie.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(web_address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        write!(stream,"GET {live_path}&follow=1 HTTP/1.1\r\nHost: {web_address}\r\nCookie: {cookie}\r\nConnection: close\r\n\r\n").unwrap();
        let mut wire = String::new();
        let mut block = [0u8;4096];
        while !wire.contains("\"text\":\"drained-\"") {
            let n = stream.read(&mut block).unwrap();
            assert!(n>0 && wire.len()<256*1024,"{wire}");
            wire.push_str(&String::from_utf8_lossy(&block[..n]));
        }
        assert!(wire.to_ascii_lowercase().contains("x-forme-stream: 1"));
        release.send(()).unwrap();
        while !wire.contains("\"delta\":\"res\"") {
            let n=stream.read(&mut block).unwrap();
            assert!(n>0 && wire.len()<256*1024,"{wire}");
            wire.push_str(&String::from_utf8_lossy(&block[..n]));
        }
        assert!(wire.contains("event: forme-text"));
        assert!(!wire.contains("private"));
        stream
    }).await.unwrap()
}

pub(super) async fn verify_stream_closed(mut subscription: TcpStream) {
    tokio::task::spawn_blocking(move || {
        subscription
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        let mut remaining = Vec::new();
        if let Err(error) = subscription.read_to_end(&mut remaining) {
            assert!(!matches!(
                error.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ));
        }
        assert!(!String::from_utf8_lossy(&remaining).contains("event: forme-"));
    })
    .await
    .unwrap();
}

pub(super) async fn verify_remote_check(address: SocketAddr, runtime: &ProductionRuntime) {
    let (cookie, csrf) = login(address).await;
    let csrf = csrf.as_str();
    let cookie = cookie.as_str();
    let run = runtime.services().aggregates.memory_cognition.clone();
    let before = runtime.services().store.run_head(&run).unwrap();
    let check = json!({"schema_version":1,"command":"check:original","run":run,
        "workspace":runtime.config().workspace,"session":"session:none","intent":"intent:none","lease":"lease:none"});
    let mut forged_check = check.clone();
    forged_check["ground_truth"] = json!({"outcome":"Completed"});
    for (token, key, body, status) in [
        ("wrong-csrf", "check:original", &check, 403),
        (csrf, "check:wrong", &check, 400),
        (csrf, "check:original", &forged_check, 400),
        (csrf, "check:original", &check, 409),
    ] {
        let response = request(
            address,
            "POST",
            "/api/v1/brain/workbench/remote-check",
            mutation_headers(address, cookie, token, key),
            body.to_string(),
        )
        .await;
        assert_eq!(response.status, status, "{}", response.body);
    }
    assert_eq!(runtime.services().store.run_head(&run).unwrap(), before);
    assert!(GatewayControl::list_runs(runtime.harness().as_ref())
        .unwrap()
        .is_empty());
}

pub(super) async fn verify(
    address: SocketAddr,
    runtime: &ProductionRuntime,
    cookie: &str,
    csrf: &str,
) {
    let run = runtime.services().aggregates.memory_cognition.clone();
    let mut ask = p::AskToLearnRecord {
        schema_version: p::SchemaVersion(1),
        goal: p::GoalFrameRef("goal:fixture".into()),
        scope: p::Scope(runtime.config().workspace.0.clone()),
        target: p::LearningTarget::UserAttribute(p::UserAttributeRef("choice".into())),
        reason: p::ReasonRef("check owner preference".into()),
        impact: p::Impact::Low,
        origin: p::SchemaDigest(String::new()),
    };
    ask.origin = ask.expected_origin().unwrap();
    let candidate = runtime
        .services()
        .cognition
        .propose_learning_reply(
            &ask,
            &p::LearningReplyRecord {
                schema_version: p::SchemaVersion(1),
                proposal: p::ProposalRef("proposal:fixture".into()),
                value: p::UserAttributeValueRef("content:owner-observation".into()),
            },
            p::EvidenceRef("evidence:owner-observation".into()),
            now_ms(),
        )
        .unwrap();
    let query = json!({"schema_version":1,"section":"Cognition","scope":null,"offset":0,"limit":1,"snapshot":null});
    let before = runtime.services().store.run_head(&run).unwrap();
    let denied = request(
        address,
        "POST",
        "/api/v1/brain/workbench/query",
        mutation_headers(address, cookie, "wrong-csrf", "query:denied"),
        query.to_string(),
    )
    .await;
    assert_eq!(denied.status, 403);
    let reply = request(
        address,
        "POST",
        "/api/v1/brain/workbench/query",
        mutation_headers(address, cookie, csrf, "query:one"),
        query.to_string(),
    )
    .await;
    assert_eq!(reply.status, 200, "{}", reply.body);
    let view = reply.json();
    assert_eq!(view["items"][0]["id"], candidate.0);
    assert_eq!(runtime.services().store.run_head(&run).unwrap(), before);
    let review = json!({"schema_version":1,"command":"review:web-one","run":run,"candidate":candidate,"expected_state":"Candidate","decision":"Reject"});
    let mismatched = request(
        address,
        "POST",
        "/api/v1/brain/workbench/review",
        mutation_headers(address, cookie, csrf, "review:wrong-key"),
        review.to_string(),
    )
    .await;
    assert_eq!(mismatched.status, 400);
    let mut forged = review.clone();
    forged["actor"] = json!("Owner");
    assert_eq!(
        request(
            address,
            "POST",
            "/api/v1/brain/workbench/review",
            mutation_headers(address, cookie, csrf, "review:web-one"),
            forged.to_string()
        )
        .await
        .status,
        400
    );
    assert_eq!(runtime.services().store.run_head(&run).unwrap(), before);
    let applied = request(
        address,
        "POST",
        "/api/v1/brain/workbench/review",
        mutation_headers(address, cookie, csrf, "review:web-one"),
        review.to_string(),
    )
    .await;
    assert_eq!(applied.status, 200, "{}", applied.body);
    assert_eq!(applied.json()["status"], "Confirmed");
    let after = runtime.services().store.run_head(&run).unwrap();
    assert_eq!(after, before + 3); // start receipt, governed rejection, confirmation
    let repeated = request(
        address,
        "POST",
        "/api/v1/brain/workbench/review",
        mutation_headers(address, cookie, csrf, "review:web-one"),
        review.to_string(),
    )
    .await;
    assert_eq!(repeated.json(), applied.json());
    assert_eq!(runtime.services().store.run_head(&run).unwrap(), after);
    let mut changed = review;
    changed["decision"] = json!("Promote");
    assert_eq!(
        request(
            address,
            "POST",
            "/api/v1/brain/workbench/review",
            mutation_headers(address, cookie, csrf, "review:web-one"),
            changed.to_string()
        )
        .await
        .status,
        409
    );
    let mut stale = query;
    stale["snapshot"] = view["digest"].clone();
    assert_eq!(
        request(
            address,
            "POST",
            "/api/v1/brain/workbench/query",
            mutation_headers(address, cookie, csrf, "query:stale"),
            stale.to_string()
        )
        .await
        .status,
        409
    );
}
