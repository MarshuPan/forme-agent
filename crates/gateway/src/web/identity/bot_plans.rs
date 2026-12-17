//! Workbench owner requests become bounded, analysis-only scheduler commands.
use super::{
    now, storage, storage_error, workbench_goals, AuthError, AuthResult, AuthenticatedWebOwner,
    WebIdentityStore,
};
use forme_protocol as p;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;

mod series;

const PREFIX: &str = "bot-plan:";
const WINDOW_MS: i64 = 3_600_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BotPlan {
    schema_version: p::SchemaVersion,
    pub(crate) command: String,
    session: p::SessionId,
    revision: u64,
    kind: PlanKind,
    at: p::Timestamp,
    note: String,
    #[serde(default)]
    series: Option<series::Series>,
}

#[derive(Deserialize, serde::Serialize)]
enum PlanKind {
    Review,
    Memory,
}

impl WebIdentityStore {
    pub(crate) fn check_general_job(
        &self,
        owner: &AuthenticatedWebOwner,
        command: &p::ScheduleCommand,
    ) -> AuthResult<()> {
        let db = self.database()?;
        storage::check_owner(&db.connection, owner, now())?;
        if command.intention.id.0.starts_with(PREFIX)
            || db
                .connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM workbench_assignments WHERE session=?1)",
                    [&command.session.0],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(storage_error)?
        {
            return Err(AuthError::AssignmentRestricted);
        }
        Ok(())
    }

    pub(crate) fn bot_plan(
        &self,
        owner: &AuthenticatedWebOwner,
        plan: BotPlan,
    ) -> AuthResult<p::ScheduleCommand> {
        let at = plan.at;
        let expires = at.checked_add(WINDOW_MS).ok_or(AuthError::InvalidInput)?;
        if plan.schema_version != p::SchemaVersion(1)
            || plan
                .series
                .as_ref()
                .is_some_and(|series| !series.matches(&plan.command, at))
            || at <= now()
            || expires > 9_007_199_254_740_991
            || plan.note.trim().is_empty()
            || plan.note.trim() != plan.note
            || plan.note.len() > 1800
            || plan.note.chars().any(|c| c.is_control() && c != '\n')
            || !plan.command.strip_prefix(PREFIX).is_some_and(|s| {
                (1..=80).contains(&s.len())
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return Err(AuthError::InvalidInput);
        }
        let mut db = self.database()?;
        let tx = db.connection.transaction().map_err(storage_error)?;
        storage::check_owner(&tx, owner, now())?;
        let digest = p::sha256_content_digest(owner.owner().0.as_bytes()).0;
        let (scope, json) = tx.query_row(
            "SELECT a.workspace, a.target FROM workbench_assignments a
             JOIN workbench_sessions s ON s.owner=a.owner AND s.session=a.session AND s.workspace=a.workspace
             WHERE a.owner=?1 AND a.session=?2 AND s.archived=0",
            params![digest, plan.session.0],
            |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)),
        ).optional().map_err(storage_error)?.ok_or(AuthError::AssignmentRestricted)?;
        let target: p::WorkbenchAssignmentTarget =
            serde_json::from_str(&json).map_err(|_| AuthError::RecoveryRequired)?;
        if !target.valid() {
            return Err(AuthError::RecoveryRequired);
        }
        let (revision, json) = tx
            .query_row(
                "SELECT revision,value FROM workbench_goals WHERE owner=?1 AND id=?2",
                params![digest, target.id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(storage_error)?
            .ok_or(AuthError::AssignmentRestricted)?;
        let goal = workbench_goals::decode(&target.id, revision, &json)?;
        let role = goal
            .bots
            .iter()
            .find(|bot| {
                Some(&bot.name) == target.bot.as_ref()
                    && bot.since_revision.unwrap_or(1) <= target.revision
            })
            .ok_or(AuthError::AssignmentRestricted)?;
        if scope != goal.workspace.0
            || goal.revision != plan.revision
            || target.revision > goal.revision
            || role.controls.as_ref().is_some_and(|c| c.paused)
            || target
                .project
                .as_ref()
                .is_some_and(|project| !goal.projects.contains(project))
        {
            return Err(AuthError::AssignmentRestricted);
        }
        let instruction = match plan.kind {
            PlanKind::Review => "定时复盘\n根据已有信息，列出进展、尚未确认的事项与下一步建议。",
            PlanKind::Memory => "记忆整理\n只提出候选记忆、依据和待确认的问题，不写入记忆。",
        };
        let mut seed = serde_json::json!({
            "schema_version": 1, "kind": plan.kind, "revision": goal.revision, "goal_id": goal.id,
            "instruction": format!("{instruction}\n仅分析已有材料，不调用工具。缺少信息时明确指出。"),
            "goal": goal.goal, "role": role.name, "duty": role.duty, "project": target.project,
            "deliverable": role.controls.as_ref().map_or("", |c| &c.deliverable),
            "note": plan.note
        });
        if let Some(profile) = role.controls.as_ref().and_then(|c| c.profile.as_ref()) {
            if !profile.soul.is_empty() || !profile.preferences.is_empty() {
                seed["role_profile"] = serde_json::json!(profile);
            }
        }
        if let Some(series) = plan.series {
            seed["series"] = serde_json::json!(series);
        }
        let schema_version = p::SchemaVersion(1);
        let budget = p::Budget("units:0".into());
        Ok(p::ScheduleCommand {
            schema_version,
            session: plan.session,
            intention: p::ProspectiveIntention {
                schema_version,
                id: p::IntentionId(plan.command),
                source: p::IntentionSource::DeferredProposal,
                trigger: p::IntentionTrigger::At(at),
                state: p::IntentionState::Pending,
                seed: p::SeedRef(seed.to_string()),
                expires_at: Some(expires),
                provenance: p::Provenance {
                    source: p::Source::UserTurn,
                    actor: p::Actor::Owner,
                    trust_tier: p::TrustTier::OwnerInput,
                    caused_by: None,
                },
            },
            envelope: p::AutonomyEnvelope {
                schema_version,
                scope: p::Scope(scope),
                capability: p::CapabilitySet {
                    schema_version,
                    capabilities: vec![],
                    permissions: vec![],
                },
                action_type: vec![p::ActionType::Analyze],
                risk_limit: p::Risk::Low,
                approval_rule: p::ApprovalRule::Deny,
                budget: budget.clone(),
                timebox: p::Timebox {
                    schema_version,
                    starts_at: at,
                    expires_at: expires,
                    max_turns: 1,
                },
                rollback: p::RollbackReq {
                    schema_version,
                    required: false,
                    boundary: None,
                },
            },
            budget,
        })
    }
}
