//! Owner UI preferences. They never grant permission or change session revisions.
use super::{
    now, storage, storage_error, AuthError, AuthResult, AuthenticatedWebOwner, WebIdentityStore,
};
use forme_protocol as p;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Preferences {
    schema_version: p::SchemaVersion,
    revision: u64,
    pinned: Vec<String>,
    favorites: Vec<String>,
    model: Option<String>,
    effort: Option<p::ThinkingEffort>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreferenceCommand {
    schema_version: p::SchemaVersion,
    pub(crate) command: String,
    revision: u64,
    change: Change,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    Pin {
        session: String,
        enabled: bool,
    },
    Favorite {
        session: String,
        enabled: bool,
    },
    Model {
        model: Option<String>,
        effort: Option<p::ThinkingEffort>,
    },
}

impl WebIdentityStore {
    pub(crate) fn preferences(
        &self,
        owner: &AuthenticatedWebOwner,
        command: Option<PreferenceCommand>,
    ) -> AuthResult<Preferences> {
        let mut db = self.database()?;
        let tx = db.connection.transaction().map_err(storage_error)?;
        storage::check_owner(&tx, owner, now())?;
        let account = p::canonical_digest(&(&owner.view().account_ref, owner.owner()))
            .map_err(|_| AuthError::Unavailable)?
            .0;
        let raw: Option<String> = tx
            .query_row(
                "SELECT value FROM conversation_preferences WHERE account=?1",
                [&account],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        let mut state: Preferences = match raw {
            None => Preferences {
                schema_version: p::SchemaVersion(1),
                revision: 0,
                pinned: vec![],
                favorites: vec![],
                model: None,
                effort: None,
            },
            Some(value) => serde_json::from_str(&value).map_err(|_| AuthError::RecoveryRequired)?,
        };
        if state.schema_version.0 != 1 {
            return Err(AuthError::RecoveryRequired);
        }
        let Some(command) = command else {
            return Ok(state);
        };
        p::validate_product_id(&command.command).map_err(|_| AuthError::InvalidInput)?;
        if command.schema_version.0 != 1 {
            return Err(AuthError::InvalidInput);
        }
        let digest = p::canonical_digest(&command)
            .map_err(|_| AuthError::InvalidInput)?
            .0;
        let lookup = "SELECT digest FROM conversation_preference_commands
                      WHERE account=?1 AND command=?2";
        let prior: Option<String> = tx
            .query_row(lookup, params![account, command.command], |row| row.get(0))
            .optional()
            .map_err(storage_error)?;
        if let Some(saved) = prior {
            return if saved == digest {
                Ok(state)
            } else {
                Err(AuthError::Conflict)
            };
        }
        if command.revision != state.revision {
            return Err(AuthError::Conflict);
        }
        match &command.change {
            Change::Model { model, effort } => {
                if model.as_ref().is_some_and(|m| {
                    m.trim().is_empty() || m.len() > 256 || m.chars().any(char::is_control)
                }) || model.is_none() && effort.is_some()
                {
                    return Err(AuthError::InvalidInput);
                }
                state.model = model.clone();
                state.effort = *effort;
            }
            Change::Pin { session, enabled } | Change::Favorite { session, enabled } => {
                p::validate_product_id(session).map_err(|_| AuthError::InvalidInput)?;
                let owner_digest = p::sha256_content_digest(owner.owner().0.as_bytes());
                let exists = "SELECT EXISTS(SELECT 1 FROM workbench_sessions
                              WHERE owner=?1 AND session=?2)";
                let present: bool = tx
                    .query_row(exists, params![owner_digest.0, session], |row| row.get(0))
                    .map_err(storage_error)?;
                if !present {
                    return Err(AuthError::InvalidInput);
                }
                let list = if matches!(command.change, Change::Pin { .. }) {
                    &mut state.pinned
                } else {
                    &mut state.favorites
                };
                list.retain(|value| value != session);
                if *enabled {
                    if list.len() >= 512 {
                        return Err(AuthError::InvalidInput);
                    }
                    list.insert(0, session.clone());
                }
            }
        }
        state.revision = state
            .revision
            .checked_add(1)
            .ok_or(AuthError::Unavailable)?;
        let json = serde_json::to_string(&state).map_err(|_| AuthError::Unavailable)?;
        tx.execute(
            "INSERT INTO conversation_preferences(account,value) VALUES(?1,?2)
            ON CONFLICT(account) DO UPDATE SET value=excluded.value",
            params![account, json],
        )
        .map_err(storage_error)?;
        tx.execute(
            "INSERT INTO conversation_preference_commands(account,command,digest) VALUES(?1,?2,?3)",
            params![account, command.command, digest],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(state)
    }
}
