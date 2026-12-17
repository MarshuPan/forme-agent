use super::*;
use serde_json::json;

#[test]
fn assignment_upgrade_keeps_history_and_never_uses_an_old_receipt_for_a_new_turn() {
    let dir = Directory::new();
    let store = claimed(&dir);
    let login_session = login(&store, now());
    let auth = owner(&store, &login_session, now());
    let mut goal = json!({
        "schema_version":1,"command":"goal:create",
        "goal":{"schema_version":1,"id":"studio","revision":0,"workspace":"workspace:studio",
            "name":"专栏","goal":"每周一篇","workflow":"复核",
            "bots":[{"schema_version":1,"name":"编辑","duty":"核对出处"}],"projects":["project:weekly"]}
    });
    store
        .save_workbench_goal(&auth, serde_json::from_value(goal.clone()).unwrap())
        .unwrap();
    store
        .database()
        .unwrap()
        .connection
        .execute_batch("DROP TABLE conversation_preference_commands; DROP TABLE conversation_preferences; DROP TABLE workbench_assignments; PRAGMA user_version=11;")
        .unwrap();
    drop(store);
    let store = open(&dir);
    let auth = owner(&store, &login_session, now());
    assert!(store.assignments(&auth).unwrap().assignments.is_empty());
    let command = || {
        serde_json::from_value(json!({"schema_version":1,
        "session":{"schema_version":1,"command":"session:one","title":"本周选题","workspace":"workspace:studio"},
        "target":{"schema_version":1,"id":"studio","revision":1,"bot":"编辑","project":"project:weekly"}
    })).unwrap()
    };
    let session = store.create_assignment(&auth, command()).unwrap();
    assert!(!store.assignments(&auth).unwrap().assignments[0].submitted);
    goal["goal"]["revision"] = json!(1);
    goal["goal"]["bots"][0]["duty"] = json!("复查出处");
    goal["command"] = json!("goal:edit");
    store
        .save_workbench_goal(&auth, serde_json::from_value(goal).unwrap())
        .unwrap();
    assert_eq!(store.create_assignment(&auth, command()).unwrap(), session);
    let request = |key: &str| p::RunRequest {
        schema_version: p::SchemaVersion(1),
        session: p::SessionRef(session.session.0.clone()),
        source: p::Source::UserTurn,
        input: p::RunInput("审核选题".into()),
        agent_profile: p::AgentProfileRef("agent:workbench".into()),
        budget: None,
        idempotency_key: Some(p::IdempotencyKey(key.into())),
    };
    let home = p::WorkspaceRef("workspace:home".into());
    let first = request("turn:one");
    let bound = store.bind_workbench_run(&auth, &first, &home).unwrap();
    assert_eq!(bound.workspace.0, "workspace:studio");
    store
        .record_workbench_run(&auth, &first, &p::RunId("run:one".into()))
        .unwrap();
    let second = request("turn:two");
    store.bind_workbench_run(&auth, &second, &home).unwrap();
    let pending = store.assignments(&auth).unwrap().assignments;
    assert!(pending[0].submitted);
    assert!(pending[0].run.is_none());
    store
        .record_workbench_run(&auth, &second, &p::RunId("run:two".into()))
        .unwrap();
    drop(store);
    let store = open(&dir);
    let current = owner(&store, &login_session, now());
    let items = store.assignments(&current).unwrap().assignments;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].run.as_ref().unwrap().0, "run:two");
    assert_eq!(items[0].target.bot.as_deref(), Some("编辑"));
    assert_eq!(items[0].target.revision, 1);
}

#[test]
fn bot_turns_check_the_live_policy_without_rebinding_accepted_commands() {
    let dir = Directory::new();
    let store = claimed(&dir);
    let login_session = login(&store, now());
    let auth = owner(&store, &login_session, now());
    let save = |revision: u64, bots: serde_json::Value| {
        let cmd = json!({
            "schema_version":1,"command":format!("save-{revision}"),
            "goal":{"schema_version":1,"id":"studio","revision":revision,"workspace":"studio",
                "name":"专栏","goal":"周刊","workflow":"","bots":bots,"projects":["weekly"]}
        });
        store.save_workbench_goal(&auth, serde_json::from_value(cmd).unwrap())
    };
    let roles = |paused: bool, limit: u16| {
        json!([{
            "schema_version":1,"name":"编辑","duty":"复核",
            "controls":{"schema_version":1,"paused":paused,"action_limit":limit,"deliverable":"附出处",
                "profile":{"schema_version":1,"soul":"先求证","preferences":"问题单列"}}
        }])
    };
    assert!(matches!(
        save(0, roles(false, 101)),
        Err(AuthError::InvalidInput)
    ));
    let mut bad = roles(false, 2);
    bad[0]["controls"]["profile"]["soul"] = json!("字".repeat(301));
    assert!(matches!(save(0, bad), Err(AuthError::InvalidInput)));
    save(0, roles(false, 2)).unwrap();
    let mut stale = roles(false, 2);
    stale[0]["controls"]["profile"] = json!(null);
    assert!(matches!(save(1, stale), Err(AuthError::Conflict)));
    let create = |key: &str, revision: u64, bot: Option<&str>| {
        store.create_assignment(&auth, serde_json::from_value(json!({
            "schema_version":1,
            "session":{"schema_version":1,"command":key,"title":"选题","workspace":"studio"},
            "target":{"schema_version":1,"id":"studio","revision":revision,"bot":bot,"project":"weekly"}
        })).unwrap())
    };
    let session = create("s1", 1, Some("编辑")).unwrap();
    let at = now() + 60_000;
    let plan = |revision: u64, at: i64| {
        serde_json::from_value(json!({
        "schema_version":1, "command":"bot-plan:one", "session":session.session.0, "revision":revision,
        "kind":"Review", "at":at, "note":"复盘本周选题"
    })).unwrap()
    };
    let mut job = store.bot_plan(&auth, plan(1, at)).unwrap();
    assert_eq!(job.envelope.scope.0, "studio");
    assert_eq!(job.session, session.session);
    assert_eq!(job.budget.0, "units:0");
    assert_eq!(job.budget, job.envelope.budget);
    assert_eq!(job.envelope.approval_rule, p::ApprovalRule::Deny);
    assert!(job.envelope.capability.permissions.is_empty());
    assert!(job.envelope.capability.capabilities.is_empty());
    assert_eq!(job.intention.expires_at, Some(at + 3_600_000));
    assert!(job.intention.seed.0.contains("附出处"));
    let seed: serde_json::Value = serde_json::from_str(&job.intention.seed.0).unwrap();
    assert_eq!(seed["role_profile"]["soul"], "先求证");
    assert_eq!(seed["role_profile"]["preferences"], "问题单列");
    assert!(store.bot_plan(&auth, plan(1, now() - 1)).is_err());
    assert!(store.bot_plan(&auth, plan(2, at)).is_err());
    assert!(store.check_general_job(&auth, &job).is_err());
    job.intention.id = p::IntentionId("other".into());
    assert!(store.check_general_job(&auth, &job).is_err());
    let turn = |s: &p::WorkbenchSessionRecord, key: &str, budget: Option<&str>| p::RunRequest {
        schema_version: p::SchemaVersion(1),
        session: p::SessionRef(s.session.0.clone()),
        source: p::Source::UserTurn,
        input: p::RunInput("本周选题".into()),
        agent_profile: p::AgentProfileRef("agent:workbench".into()),
        budget: budget.map(|value| p::Budget(value.into())),
        idempotency_key: Some(p::IdempotencyKey(key.into())),
    };
    let bind =
        |req: &p::RunRequest| store.bind_workbench_run(&auth, req, &p::WorkspaceRef("home".into()));
    for invalid in [None, Some("units:3"), Some("2"), Some("units:02")] {
        assert!(matches!(
            bind(&turn(&session, "first", invalid)),
            Err(AuthError::AssignmentRestricted)
        ));
    }
    let first = turn(&session, "first", Some("units:2"));
    bind(&first).unwrap();
    store
        .record_workbench_run(&auth, &first, &p::RunId("run:confirmed".into()))
        .unwrap();
    assert!(matches!(
        save(1, json!([{"schema_version":1,"name":"编辑","duty":"改稿"}])),
        Err(AuthError::Conflict)
    ));
    save(1, roles(true, 2)).unwrap();
    assert!(store.bot_plan(&auth, plan(2, at)).is_err());
    assert_eq!(create("s1", 1, Some("编辑")).unwrap(), session);
    assert!(matches!(
        create("s2", 2, Some("编辑")),
        Err(AuthError::Conflict)
    ));
    assert_eq!(bind(&first).unwrap().run.unwrap().0, "run:confirmed");
    assert!(matches!(
        bind(&turn(&session, "first", None)),
        Err(AuthError::Conflict)
    ));
    assert!(matches!(
        bind(&turn(&session, "second", Some("units:2"))),
        Err(AuthError::AssignmentRestricted)
    ));
    let project = create("s3", 2, None).unwrap();
    bind(&turn(&project, "project", None)).unwrap();
    save(2, roles(false, 0)).unwrap();
    assert!(matches!(
        bind(&turn(&session, "second", Some("units:2"))),
        Err(AuthError::AssignmentRestricted)
    ));
    bind(&turn(&session, "second", Some("units:0"))).unwrap();
    save(3, json!([])).unwrap();
    let mut replacement = roles(false, 0);
    replacement[0]["since_revision"] = json!(1);
    save(4, replacement).unwrap();
    assert!(store.bot_plan(&auth, plan(5, at)).is_err());
    assert!(matches!(
        bind(&turn(&session, "third", Some("units:0"))),
        Err(AuthError::AssignmentRestricted)
    ));
    let fresh = create("s4", 5, Some("编辑")).unwrap();
    bind(&turn(&fresh, "fresh", Some("units:0"))).unwrap();
}
