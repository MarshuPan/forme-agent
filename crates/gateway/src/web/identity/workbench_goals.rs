//! Workbench presentation metadata. No execution, capability or memory grants.
use forme_protocol as p;
use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::{
    now, storage, storage_error, AuthError, AuthResult, AuthenticatedWebOwner, WebIdentityStore,
};

const GOAL_LIMIT: u32 = 64;

pub(super) fn decode(id: &str, revision: i64, json: &str) -> AuthResult<p::WorkbenchGoal> {
    let revision = u64::try_from(revision).map_err(|_| AuthError::RecoveryRequired)?;
    let goal: p::WorkbenchGoal =
        serde_json::from_str(json).map_err(|_| AuthError::RecoveryRequired)?;
    if revision == 0 || goal.revision != revision || goal.id != id || !goal.valid() {
        return Err(AuthError::RecoveryRequired);
    }
    Ok(goal)
}

impl WebIdentityStore {
    pub(crate) fn workbench_goals(
        &self,
        owner: &AuthenticatedWebOwner,
    ) -> AuthResult<p::WorkbenchGoalList> {
        let db = self.database()?;
        storage::check_owner(&db.connection, owner, now())?;
        let digest = p::sha256_content_digest(owner.owner().0.as_bytes()).0;
        let mut query = db.connection.prepare(
            "SELECT id, revision, value FROM workbench_goals WHERE owner=?1 ORDER BY rowid LIMIT ?2"
        ).map_err(storage_error)?;
        let mut rows = query
            .query(params![digest, GOAL_LIMIT + 1])
            .map_err(storage_error)?;
        let mut goals = Vec::new();
        while let Some(row) = rows.next().map_err(storage_error)? {
            if goals.len() == GOAL_LIMIT as usize {
                return Err(AuthError::RecoveryRequired);
            }
            let id: String = row.get(0).map_err(storage_error)?;
            let revision = row.get(1).map_err(storage_error)?;
            let value: String = row.get(2).map_err(storage_error)?;
            goals.push(decode(&id, revision, &value)?);
        }
        Ok(p::WorkbenchGoalList {
            schema_version: p::SchemaVersion(1),
            goals,
        })
    }

    pub(crate) fn save_workbench_goal(
        &self,
        owner: &AuthenticatedWebOwner,
        request: p::WorkbenchGoalCommand,
    ) -> AuthResult<p::WorkbenchGoalReceipt> {
        if !request.valid() {
            return Err(AuthError::InvalidInput);
        }
        let mut db = self.database()?;
        let digest = p::sha256_content_digest(owner.owner().0.as_bytes()).0;
        let binding = p::canonical_digest(&("workbench-goal-v1", &digest, &request))
            .map_err(|_| AuthError::Unavailable)?
            .0;
        let tx = db
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        storage::check_owner(&tx, owner, now())?;
        let command = request.command;
        let mut goal = request.goal;
        let receipt = p::WorkbenchGoalReceipt {
            schema_version: p::SchemaVersion(1),
            command,
            id: goal.id.clone(),
            revision: goal.revision + 1,
        };
        let next_revision = i64::try_from(receipt.revision).map_err(|_| AuthError::InvalidInput)?;
        let previous = tx
            .query_row(
                "SELECT owner, binding, revision FROM workbench_goal_commands WHERE command=?1",
                [&receipt.command.0],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?;
        if let Some((stored_owner, stored_binding, revision)) = previous {
            if stored_owner != digest || stored_binding != binding {
                return Err(AuthError::Conflict);
            }
            if revision != next_revision {
                return Err(AuthError::RecoveryRequired);
            }
            return Ok(receipt);
        }

        let current = tx
            .query_row(
                "SELECT revision, value FROM workbench_goals WHERE owner=?1 AND id=?2",
                params![digest, goal.id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(storage_error)?;
        if let Some((revision, json)) = current {
            let old = decode(&goal.id, revision, &json)?;
            if old.workspace != goal.workspace || old.revision != goal.revision {
                return Err(AuthError::Conflict);
            }
            for role in &mut goal.bots {
                let previous = old.bots.iter().find(|bot| bot.name == role.name);
                if role.controls.is_none() && previous.is_some_and(|bot| bot.controls.is_some()) {
                    return Err(AuthError::Conflict);
                }
                if previous
                    .and_then(|bot| bot.controls.as_ref())
                    .is_some_and(|c| c.profile.is_some())
                    && role.controls.as_ref().is_none_or(|c| c.profile.is_none())
                {
                    return Err(AuthError::Conflict);
                }
                role.since_revision =
                    Some(previous.map_or(receipt.revision, |bot| bot.since_revision.unwrap_or(1)));
            }
        } else {
            let count: u32 = tx
                .query_row(
                    "SELECT COUNT(*) FROM workbench_goals WHERE owner=?1",
                    [&digest],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            if count >= GOAL_LIMIT || goal.revision != 0 {
                return Err(AuthError::Conflict);
            }
        }
        goal.revision = receipt.revision;
        let value = serde_json::to_string(&goal).map_err(|_| AuthError::Unavailable)?;
        tx.execute(
            "INSERT INTO workbench_goals (owner, id, revision, value) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(owner, id) DO UPDATE SET revision=excluded.revision, value=excluded.value",
            params![digest, goal.id, next_revision, value],
        )
        .map_err(storage_error)?;
        tx.execute(
            "INSERT INTO workbench_goal_commands(command, owner, binding, revision)
             VALUES (?1, ?2, ?3, ?4)",
            params![receipt.command.0, digest, binding, next_revision],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(receipt)
    }
}
