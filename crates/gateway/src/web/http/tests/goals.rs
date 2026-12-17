use super::*;

#[test]
fn owner_goal_edits_are_versioned_scoped_and_replayable() {
    let fixture = Fixture::new(true);
    let path = "/api/v1/workbench/goals";
    assert_eq!(fixture.request("GET", path, &[], "").status, 401);
    let (cookie, csrf) = fixture.login();
    let read = || {
        let response = fixture.request("GET", path, &[("Cookie", cookie.clone())], "");
        assert_eq!(response.status, 200);
        serde_json::from_str::<Value>(&response.body).unwrap()
    };
    assert_eq!(read()["goals"], json!([]));
    let write = |key: &str, token: &str, command: &Value| {
        fixture.request(
            "PUT",
            path,
            &[
                ("Origin", fixture.origin()),
                ("Cookie", cookie.clone()),
                ("X-Forme-Csrf", token.into()),
                ("Idempotency-Key", key.into()),
            ],
            &command.to_string(),
        )
    };
    let first = json!({
        "schema_version":1, "command":"goal:create",
        "goal":{"schema_version":1, "id":"studio", "revision":0, "name":"写作",
            "workspace":"workspace:notes", "goal":"完成每月专栏", "workflow":"编辑复核",
            "bots":[{"schema_version":1,"name":"编辑","duty":"核查引用"}],"projects":[]}
    });
    assert_eq!(write("goal:create", &"0".repeat(64), &first).status, 403);
    assert_eq!(write("goal:other", &csrf, &first).status, 400);
    let receipt = write("goal:create", &csrf, &first);
    assert_eq!(receipt.status, 200);
    let mut next = first.clone();
    next["goal"]["name"] = json!("专栏");
    assert_eq!(write("goal:create", &csrf, &next).status, 409);
    next["command"] = json!("goal:edit");
    assert_eq!(write("goal:edit", &csrf, &next).status, 409);
    next["goal"]["revision"] = json!(1);
    next["goal"]["workspace"] = json!("workspace:other");
    assert_eq!(write("goal:edit", &csrf, &next).status, 409);
    next["goal"]["workspace"] = json!("workspace:notes");
    assert_eq!(write("goal:edit", &csrf, &next).status, 200);
    assert_eq!(write("goal:create", &csrf, &first).body, receipt.body);
    let saved = read();
    assert_eq!(saved["goals"][0]["revision"], 2);
    assert_eq!(saved["goals"][0]["name"], "专栏");
    next["goal"]["bots"] = json!([
        {"schema_version":1,"name":"编辑","duty":"校对"},
        {"schema_version":1,"name":"编辑","duty":"复核"}
    ]);
    assert_eq!(write("goal:edit", &csrf, &next).status, 400);
}

#[test]
fn assignment_create_rejects_scope_or_role_drift_without_orphan_sessions() {
    let fixture = Fixture::new(true);
    let path = "/api/v1/workbench/assignments";
    assert_eq!(fixture.request("GET", path, &[], "").status, 401);
    let (cookie, csrf) = fixture.login();
    let write = |method: &str, path: &str, token: &str, key: &str, value: &Value| {
        fixture.request(
            method,
            path,
            &[
                ("Origin", fixture.origin()),
                ("Cookie", cookie.clone()),
                ("X-Forme-Csrf", token.into()),
                ("Idempotency-Key", key.into()),
            ],
            &value.to_string(),
        )
    };
    let read = |path: &str| {
        let reply = fixture.request("GET", path, &[("Cookie", cookie.clone())], "");
        assert_eq!(reply.status, 200);
        serde_json::from_str::<Value>(&reply.body).unwrap()
    };
    let goal = json!({"schema_version":1,"command":"goal:save",
        "goal":{"schema_version":1,"id":"g","revision":0,"workspace":"scope","name":"专栏",
        "goal":"例会","workflow":"","bots":[{"schema_version":1,"name":"编辑","duty":"汇总"}],"projects":["p"]}});
    assert_eq!(
        write("PUT", "/api/v1/workbench/goals", &csrf, "goal:save", &goal).status,
        200
    );
    let original = json!({"schema_version":1,
        "session":{"schema_version":1,"command":"a:create","workspace":"scope","title":"本周"},
        "target":{"schema_version":1,"id":"g","revision":1,"bot":"编辑","project":"p"}});
    assert_eq!(
        write("POST", path, &"0".repeat(64), "a:create", &original).status,
        403
    );
    assert_eq!(write("POST", path, &csrf, "other", &original).status, 400);
    for (field, value) in [
        ("bot", json!("missing")),
        ("project", json!("other")),
        ("revision", json!(2)),
        ("id", json!("else")),
    ] {
        let mut bad = original.clone();
        bad["target"][field] = value;
        assert_eq!(write("POST", path, &csrf, "a:create", &bad).status, 409);
    }
    let mut bad = original.clone();
    bad["session"]["workspace"] = json!("else");
    assert_eq!(write("POST", path, &csrf, "a:create", &bad).status, 409);
    assert_eq!(read("/api/v1/sessions")["sessions"], json!([]));
    assert_eq!(read(path)["assignments"], json!([]));
    let created = write("POST", path, &csrf, "a:create", &original);
    assert_eq!(created.status, 200);
    assert_eq!(
        write("POST", path, &csrf, "a:create", &original).body,
        created.body
    );
    let mut altered = original.clone();
    altered["target"]["bot"] = Value::Null;
    assert_eq!(write("POST", path, &csrf, "a:create", &altered).status, 409);
    assert_eq!(
        write(
            "POST",
            "/api/v1/sessions",
            &csrf,
            "a:create",
            &original["session"]
        )
        .status,
        409
    );
    let session: Value = serde_json::from_str(&created.body).unwrap();
    let id = session["session"].as_str().unwrap();
    let update = json!({"schema_version":1,"session":id,"command":"a:scope",
        "expected_updated_at":session["updated_at"],"mutation":{"operation":"associate_workspace","workspace":"else"}});
    assert_eq!(
        write(
            "PUT",
            &format!("/api/v1/sessions/{id}"),
            &csrf,
            "a:scope",
            &update
        )
        .status,
        409
    );
    let items = read(path);
    assert_eq!(items["assignments"][0]["target"], original["target"]);
    assert_eq!(items["assignments"][0]["submitted"], false);
}
