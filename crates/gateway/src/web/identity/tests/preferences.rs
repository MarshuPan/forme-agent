use super::*;
use serde_json::json;

#[test]
fn preferences_upgrade_v12_and_survive_reopen_without_changing_session() {
    let dir = Directory::new();
    let store = claimed(&dir);
    let session = login(&store, now());
    store
        .database()
        .unwrap()
        .connection
        .execute_batch(
            "DROP TABLE conversation_preference_commands;
         DROP TABLE conversation_preferences;
         PRAGMA user_version=12;",
        )
        .unwrap();
    drop(store);
    let store = open(&dir);
    let auth = owner(&store, &session, now());
    let command = || {
        serde_json::from_value(json!({
            "schema_version":1,"revision":0,"command":"pref:reopen",
            "change":{"kind":"model","model":"model:chosen","effort":"medium"}
        }))
        .unwrap()
    };
    let first = serde_json::to_value(store.preferences(&auth, Some(command())).unwrap()).unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(first["model"], "model:chosen");
    drop(store);
    let store = open(&dir);
    let auth = owner(&store, &session, now());
    for action in [None, Some(command())] {
        let read = store.preferences(&auth, action).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), first);
    }
}
