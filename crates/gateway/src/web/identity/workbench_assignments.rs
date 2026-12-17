//! Immutable workbench context for a conversation. The core alone reports run status.
use forme_protocol as p;
use rusqlite::{params, OptionalExtension, Transaction};

use super::{
    now, storage, storage_error, workbench_goals, AuthError, AuthResult, AuthenticatedWebOwner,
    WebIdentityStore,
};

pub(super) fn prepare_assignment(
    tx: &Transaction<'_>,
    owner: &str,
    session: &mut p::WorkbenchSessionRecord,
    target: &p::WorkbenchAssignmentTarget,
) -> AuthResult<()> {
    let workspace = session.workspace.as_ref().ok_or(AuthError::InvalidInput)?;
    let (revision, value) = tx
        .query_row(
            "SELECT revision,value FROM workbench_goals WHERE owner=?1 AND id=?2",
            params![owner, target.id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(AuthError::Conflict)?;
    let goal = workbench_goals::decode(&target.id, revision, &value)?;
    if goal.revision != target.revision
        || goal.workspace != *workspace
        || target.bot.as_ref().is_some_and(|name| {
            !goal
                .bots
                .iter()
                .any(|bot| &bot.name == name && !bot.controls.as_ref().is_some_and(|v| v.paused))
        })
        || target
            .project
            .as_ref()
            .is_some_and(|id| !goal.projects.contains(id))
    {
        return Err(AuthError::Conflict);
    }
    if let Some(name) = &target.bot {
        let role = goal
            .bots
            .iter()
            .find(|b| &b.name == name)
            .ok_or(AuthError::Conflict)?;
        let since = role.since_revision.unwrap_or(1).to_string();
        let bytes = serde_json::to_vec(&[&workspace.0, &goal.id, name, &since])
            .map_err(|_| AuthError::Unavailable)?;
        let digest = p::sha256_content_digest(&bytes);
        let key = digest
            .0
            .strip_prefix("sha256:")
            .ok_or(AuthError::Unavailable)?;
        let nonce = session
            .session
            .0
            .strip_prefix("session:sha256:")
            .ok_or(AuthError::Unavailable)?;
        session.session.0 = format!("session:bot-v1:{key}:{nonce}");
    }
    let target = serde_json::to_string(target).map_err(|_| AuthError::Unavailable)?;
    tx.execute(
        "INSERT INTO workbench_assignments(session,owner,workspace,target) VALUES(?1,?2,?3,?4)",
        params![session.session.0, owner, workspace.0, target],
    )
    .map_err(storage_error)?;
    Ok(())
}

// Only new commands reach this check. A previously bound request must keep its
// exact input, scope and budget even if the owner later edits the team.
pub(super) fn check_turn(
    tx: &Transaction<'_>,
    owner: &str,
    request: &p::RunRequest,
    workspace: &p::WorkspaceRef,
) -> AuthResult<()> {
    let Some((bound_owner, scope, json)) = tx
        .query_row(
            "SELECT owner,workspace,target FROM workbench_assignments WHERE session=?1",
            [&request.session.0],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
    else {
        return Ok(());
    };
    let target: p::WorkbenchAssignmentTarget =
        serde_json::from_str(&json).map_err(|_| AuthError::RecoveryRequired)?;
    if bound_owner != owner || scope != workspace.0 || !target.valid() {
        return Err(AuthError::RecoveryRequired);
    }
    let (revision, value) = tx
        .query_row(
            "SELECT revision,value FROM workbench_goals WHERE owner=?1 AND id=?2",
            params![owner, target.id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(AuthError::AssignmentRestricted)?;
    let goal = workbench_goals::decode(&target.id, revision, &value)?;
    if goal.workspace != *workspace
        || target.revision > goal.revision
        || target
            .project
            .is_some_and(|id| !goal.projects.contains(&id))
    {
        return Err(AuthError::AssignmentRestricted);
    }
    if let Some(name) = target.bot {
        let role = goal
            .bots
            .iter()
            .find(|r| r.name == name && r.since_revision.unwrap_or(1) <= target.revision)
            .ok_or(AuthError::AssignmentRestricted)?;
        if let Some(controls) = &role.controls {
            if controls.paused
                || controls.action_limit.is_some_and(|limit| {
                    request.budget.as_ref() != Some(&p::Budget(format!("units:{limit}")))
                })
            {
                return Err(AuthError::AssignmentRestricted);
            }
        }
    }
    Ok(())
}

impl WebIdentityStore {
    pub(crate) fn create_assignment(
        &self,
        owner: &AuthenticatedWebOwner,
        request: p::WorkbenchAssignmentCreate,
    ) -> AuthResult<p::WorkbenchSessionRecord> {
        if request.schema_version != p::SchemaVersion(1)
            || !request.target.valid()
            || request.session.workspace.is_none()
        {
            return Err(AuthError::InvalidInput);
        }
        self.create_session_with_target(owner, request.session, Some(&request.target))
    }

    pub(crate) fn assignments(
        &self,
        owner: &AuthenticatedWebOwner,
    ) -> AuthResult<p::WorkbenchAssignmentList> {
        let db = self.database()?;
        storage::check_owner(&db.connection, owner, now())?;
        let digest = p::sha256_content_digest(owner.owner().0.as_bytes()).0;
        // A newer unresolved submission must not inherit an older successful result.
        let mut query = db
            .connection
            .prepare(
                "SELECT a.session,a.workspace,a.target,s.workspace,c.workspace,c.run
             FROM workbench_assignments a
             JOIN workbench_sessions s ON s.owner=a.owner AND s.session=a.session
             LEFT JOIN workbench_run_commands c ON c.rowid=(
                 SELECT r.rowid FROM workbench_run_commands r
                 WHERE r.owner=a.owner AND r.session=a.session
                 ORDER BY r.created DESC,r.rowid DESC LIMIT 1
             )
             WHERE a.owner=?1 ORDER BY COALESCE(c.created,s.created) DESC,a.rowid DESC",
            )
            .map_err(storage_error)?;
        let mut rows = query.query([digest]).map_err(storage_error)?;
        let mut assignments = Vec::new();
        while let Some(row) = rows.next().map_err(storage_error)? {
            let session: String = row.get(0).map_err(storage_error)?;
            let workspace: String = row.get(1).map_err(storage_error)?;
            let json: String = row.get(2).map_err(storage_error)?;
            let target: p::WorkbenchAssignmentTarget =
                serde_json::from_str(&json).map_err(|_| AuthError::RecoveryRequired)?;
            let scope: Option<String> = row.get(3).map_err(storage_error)?;
            let submitted: Option<String> = row.get(4).map_err(storage_error)?;
            let run: Option<String> = row.get(5).map_err(storage_error)?;
            if !target.valid()
                || session.is_empty()
                || workspace.is_empty()
                || scope.as_ref() != Some(&workspace)
                || submitted.as_ref().is_some_and(|bound| bound != &workspace)
                || run.as_ref().is_some_and(|id| id.trim().is_empty())
            {
                return Err(AuthError::RecoveryRequired);
            }
            assignments.push(p::WorkbenchAssignment {
                schema_version: p::SchemaVersion(1),
                session: p::SessionId(session),
                workspace: p::WorkspaceRef(workspace),
                target,
                submitted: submitted.is_some(),
                run: run.map(p::RunId),
            });
        }
        Ok(p::WorkbenchAssignmentList {
            schema_version: p::SchemaVersion(1),
            assignments,
        })
    }
}
