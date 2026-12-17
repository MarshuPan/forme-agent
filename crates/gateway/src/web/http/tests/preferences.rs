use super::*;

#[test]
fn preferences_validate_session_owner_revision_and_replay() {
    let fixture = Fixture::new(true);
    let path = "/api/v1/workbench/preferences";
    assert_eq!(fixture.request("GET", path, &[], "").status, 401);
    let (cookie, csrf) = fixture.login();
    let get = || {
        let response = fixture.request("GET", path, &[("Cookie", cookie.clone())], "");
        assert_eq!(response.status, 200);
        serde_json::from_str::<Value>(&response.body).unwrap()
    };
    let send = |method: &str, url: &str, key: &str, token: &str, body: &Value| {
        fixture.request(
            method,
            url,
            &[
                ("Origin", fixture.origin()),
                ("Cookie", cookie.clone()),
                ("X-Forme-Csrf", token.into()),
                ("Idempotency-Key", key.into()),
            ],
            &body.to_string(),
        )
    };
    assert_eq!(get()["revision"], 0);
    let create =
        json!({"schema_version":1,"command":"session:new","title":"Notes","workspace":null});
    let created = send("POST", "/api/v1/sessions", "session:new", &csrf, &create);
    assert_eq!(created.status, 200, "{}", created.body);
    let row: Value = serde_json::from_str(&created.body).unwrap();
    let mut mark = json!({"schema_version":1,"command":"mark:1","revision":0,
        "change":{"kind":"pin","session":"unknown","enabled":true}});
    assert_eq!(send("PUT", path, "mark:1", &csrf, &mark).status, 400);
    mark["change"]["session"] = row["session"].clone();
    assert_eq!(
        send("PUT", path, "mark:1", &"0".repeat(64), &mark).status,
        403
    );
    assert_eq!(send("PUT", path, "mark:2", &csrf, &mark).status, 400);
    assert_eq!(send("PUT", path, "mark:1", &csrf, &mark).status, 200);
    let mut second = mark.clone();
    second["change"]["kind"] = json!("favorite");
    assert_eq!(send("PUT", path, "mark:1", &csrf, &second).status, 409);
    second["command"] = json!("mark:2");
    assert_eq!(send("PUT", path, "mark:2", &csrf, &second).status, 409);
    second["revision"] = json!(1);
    assert_eq!(send("PUT", path, "mark:2", &csrf, &second).status, 200);
    let mut choice = json!({"schema_version":1,"command":"mark:3","revision":2,
        "change":{"kind":"model","model":"model:owner","effort":"high","fast":true}});
    assert_ne!(send("PUT", path, "mark:3", &csrf, &choice).status, 200);
    choice["change"].as_object_mut().unwrap().remove("fast");
    assert_eq!(send("PUT", path, "mark:3", &csrf, &choice).status, 200);
    assert_eq!(send("PUT", path, "mark:1", &csrf, &mark).status, 200);
    let current = get();
    assert_eq!(current["revision"], 3);
    assert_eq!(current["pinned"][0], row["session"]);
    assert_eq!(current["favorites"][0], row["session"]);
    assert_eq!(current["effort"], "high");
    let sessions = fixture.request("GET", "/api/v1/sessions", &[("Cookie", cookie.clone())], "");
    assert_eq!(
        serde_json::from_str::<Value>(&sessions.body).unwrap()["sessions"][0],
        row
    );
}
