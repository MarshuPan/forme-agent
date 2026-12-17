use super::*;

#[test]
fn goal_upgrade_from_v10_keeps_the_authenticated_session() {
    let directory = Directory::new();
    let store = claimed(&directory);
    let session = login(&store, now());
    store
        .database()
        .unwrap()
        .connection
        .execute_batch(
            "DROP TABLE conversation_preference_commands; DROP TABLE conversation_preferences; DROP TABLE workbench_assignments; DROP TABLE workbench_goal_commands; DROP TABLE workbench_goals;
             PRAGMA user_version=10;",
        )
        .unwrap();
    drop(store);
    let store = open(&directory);
    let current = owner(&store, &session, now());
    assert_eq!(current.owner().0, "owner:fixture");
    assert!(store.workbench_goals(&current).unwrap().goals.is_empty());
}

#[test]
fn identity_known_schema_upgrade_preserves_existing_account_and_session() {
    let directory = Directory::new();
    let store = claimed(&directory);
    let session = login(&store, NOW);
    store
        .database()
        .unwrap()
        .connection
        .execute_batch(
            "DROP TABLE login_challenges; DROP TABLE setup_sessions;
             DROP TABLE conversation_preference_commands; DROP TABLE conversation_preferences; DROP TABLE workbench_assignments; DROP TABLE workbench_goals; DROP TABLE workbench_goal_commands;
             PRAGMA user_version=1;",
        )
        .unwrap();
    drop(store);
    let store = open(&directory);
    assert_eq!(
        owner(&store, &session, NOW + 1).view().owner.0,
        "owner:fixture"
    );
    let version: i64 = store
        .database()
        .unwrap()
        .connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, 13);
    let goal_count: i64 = store
        .database()
        .unwrap()
        .connection
        .query_row("SELECT count(*) FROM workbench_goals", [], |row| row.get(0))
        .unwrap();
    assert_eq!(goal_count, 0);
    let workbench_commands: i64 = store
        .database()
        .unwrap()
        .connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='workbench_run_commands'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(workbench_commands, 1);
    let password_commands: i64 = store
        .database()
        .unwrap()
        .connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='password_change_commands'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(password_commands, 1);
    let proposal_commands: i64 = store
        .database()
        .unwrap()
        .connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='workbench_proposal_commands'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(proposal_commands, 1);
    store.login_challenge_at(NOW + 2).unwrap();
}
