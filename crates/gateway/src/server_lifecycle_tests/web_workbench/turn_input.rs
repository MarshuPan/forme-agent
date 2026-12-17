use super::*;

pub(super) async fn verify(
    fixture: &Fixture,
    runtime: &ProductionRuntime,
    web_address: SocketAddr,
    cookie: &str,
    csrf: &str,
    session: &p::SessionId,
    run: &p::RunId,
) {
    fixture.wait_for_model().await;
    let queue = format!("/api/v1/sessions/{}/next", session.0);
    let read_headers = || vec![("Cookie", cookie.to_owned())];
    let sessions = request(
        web_address,
        "GET",
        "/api/v1/sessions",
        read_headers(),
        String::new(),
    )
    .await
    .json();
    let revision = &sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["session"] == session.0)
        .unwrap()["updated_at"];
    let composer = json!({"schema_version":1,"model":"model:composer","permission":"delegate","effort":"high","fast":true});
    let queued = json!({"schema_version":1,"key":"queued:one","run":run,"session":session,
        "workspace":"workspace:web-associated","revision":revision,"profile":fixture.config.agent_profile,"text":"follow up","composer":composer});
    let submit = json!({"schema_version":1,"source":"UserTurn","session":session,
        "agent_profile":fixture.config.agent_profile,"input":"follow up","budget":null,"idempotency_key":"queued:one","composer":composer});
    let headers = || mutation_headers(web_address, cookie, csrf, "queued:one");
    let mut stale = queued.clone();
    stale["revision"] = json!(1);
    assert_eq!(
        request(web_address, "PUT", &queue, headers(), stale.to_string())
            .await
            .status,
        409
    );
    let mut removed = queued.clone();
    removed["key"] = json!("queued:removed");
    let other = || mutation_headers(web_address, cookie, csrf, "queued:removed");
    assert_eq!(
        request(web_address, "PUT", &queue, other(), removed.to_string())
            .await
            .status,
        200
    );
    assert_eq!(
        request(
            web_address,
            "POST",
            &queue,
            other(),
            json!({"schema_version":1,"key":"queued:removed"}).to_string()
        )
        .await
        .status,
        200
    );
    assert_eq!(
        request(web_address, "PUT", &queue, other(), removed.to_string())
            .await
            .status,
        409
    );
    for _ in 0..2 {
        let saved = request(web_address, "PUT", &queue, headers(), queued.to_string()).await;
        assert_eq!(saved.status, 200, "{}", saved.body);
    }
    let mut changed = queued.clone();
    changed["text"] = json!("another draft");
    assert_eq!(
        request(web_address, "PUT", &queue, headers(), changed.to_string())
            .await
            .status,
        409
    );
    let restored = request(web_address, "GET", &queue, read_headers(), String::new()).await;
    assert_eq!(restored.json()["draft"], queued);
    let early = request(
        web_address,
        "POST",
        "/api/v1/brain/runs",
        headers(),
        submit.to_string(),
    )
    .await;
    assert_eq!(early.status, 409, "{}", early.body);
    let cursor = events(runtime, run).last().unwrap().stream_seq;
    let body = json!({"schema_version":1,"command":"adjust:owner","session":session,"run":run,"after":cursor,"text":"owner revision only in context"});
    let path = format!("/api/v1/brain/runs/{}/adjust", run.0);
    for (key, csrf_value, session_value) in [
        ("adjust:mismatch", csrf, session.0.as_str()),
        ("adjust:owner", "wrong", session.0.as_str()),
        ("adjust:owner", csrf, "session:other"),
    ] {
        let mut invalid = body.clone();
        invalid["session"] = json!(session_value);
        let response = request(
            web_address,
            "POST",
            &path,
            mutation_headers(web_address, cookie, csrf_value, key),
            invalid.to_string(),
        )
        .await;
        assert!((400..500).contains(&response.status), "{}", response.body);
    }
    for _ in 0..2 {
        let response = request(
            web_address,
            "POST",
            &path,
            mutation_headers(web_address, cookie, csrf, "adjust:owner"),
            body.to_string(),
        )
        .await;
        assert_eq!(response.status, 200, "{}", response.body);
        assert_eq!(response.json()["state"], "accepted");
    }
    fixture.release.send(()).unwrap();
    fixture.release.send(()).unwrap();
    let list = super::super::turn_actions::await_result(runtime, run).await;
    assert!(list.iter().any(|e| e.kind == p::EventKind::RunComplete));
    let live = request(
        web_address,
        "GET",
        &format!("/api/v1/brain/runs/{}/events?after={cursor}", run.0),
        vec![("Cookie", cookie.to_owned())],
        String::new(),
    )
    .await;
    assert_eq!(live.status, 200, "{}", live.body);
    assert_eq!(live.body.matches("forme:turn-input").count(), 2);
    assert!(live.body.contains("applied"));
    assert!(!live.body.contains("owner revision only in context"));
    assert_eq!(fixture.calls.load(Ordering::SeqCst), 2);
    let (another, _) = login(web_address).await;
    assert!(request(
        web_address,
        "GET",
        &queue,
        vec![("Cookie", another)],
        String::new()
    )
    .await
    .json()["draft"]
        .is_null());
    let mut cancelled = submit.clone();
    cancelled["idempotency_key"] = json!("queued:removed");
    assert_eq!(
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            other(),
            cancelled.to_string()
        )
        .await
        .status,
        409
    );
    let mut other_model = submit.clone();
    other_model["composer"]["fast"] = json!(false);
    assert_eq!(
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            headers(),
            other_model.to_string()
        )
        .await
        .status,
        409
    );
    let mut altered = submit.clone();
    altered["input"] = json!("changed content");
    assert_eq!(
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            headers(),
            altered.to_string()
        )
        .await
        .status,
        409
    );
    fixture.release.send(()).unwrap();
    let (first, again) = tokio::join!(
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            headers(),
            submit.to_string()
        ),
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            headers(),
            submit.to_string()
        )
    );
    assert_eq!(first.status, 202, "{}", first.body);
    assert_eq!(again.status, 202, "{}", again.body);
    assert_eq!(first.json(), again.json());
    let next: p::RunId = serde_json::from_value(first.json()).unwrap();
    let list = super::super::turn_actions::await_result(runtime, &next).await;
    assert!(list.iter().any(|e| e.kind == p::EventKind::RunComplete));
    assert_eq!(fixture.calls.load(Ordering::SeqCst), 3);
    {
        let requests = fixture.requests.lock().unwrap();
        assert!(requests[0].get("service_tier").is_none());
        let actual = &requests[2];
        assert_eq!(actual["model"], "gpt-5.4");
        assert_eq!(actual["reasoning_effort"], "high");
        assert_eq!(actual["service_tier"], "priority");
    }
    assert_eq!(
        request(
            web_address,
            "POST",
            "/api/v1/brain/runs",
            headers(),
            other_model.to_string()
        )
        .await
        .status,
        409
    );
    assert!(
        request(web_address, "GET", &queue, read_headers(), String::new())
            .await
            .json()["draft"]
            .is_null()
    );
}
