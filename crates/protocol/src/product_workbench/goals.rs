//! Owner-authored workbench organization. These records cannot authorize a run.
use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{
    IdempotencyKey, RunId, SchemaVersion, SessionId, WorkbenchSessionCreate, WorkspaceRef,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchRole {
    pub schema_version: SchemaVersion,
    pub name: String,
    pub duty: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controls: Option<WorkbenchRoleControls>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since_revision: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchRoleControls {
    pub schema_version: SchemaVersion,
    pub paused: bool,
    pub action_limit: Option<u16>,
    pub deliverable: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<WorkbenchRoleProfile>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchRoleProfile {
    pub schema_version: SchemaVersion,
    pub soul: String,
    pub preferences: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchGoal {
    pub schema_version: SchemaVersion,
    pub id: String,
    pub revision: u64,
    pub workspace: WorkspaceRef,
    pub name: String,
    pub goal: String,
    pub workflow: String,
    pub bots: Vec<WorkbenchRole>,
    pub projects: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchGoalList {
    pub schema_version: SchemaVersion,
    pub goals: Vec<WorkbenchGoal>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchGoalCommand {
    pub schema_version: SchemaVersion,
    pub command: IdempotencyKey,
    pub goal: WorkbenchGoal,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchGoalReceipt {
    pub schema_version: SchemaVersion,
    pub command: IdempotencyKey,
    pub id: String,
    pub revision: u64,
}

fn line(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.len() <= limit
        && !value.chars().any(char::is_control)
}

fn paragraph(value: &str, limit: usize) -> bool {
    value.trim() == value
        && value.len() <= limit
        && !value.chars().any(|ch| ch.is_control() && ch != '\n')
}

impl WorkbenchGoal {
    pub fn valid(&self) -> bool {
        let mut names = BTreeSet::new();
        let mut projects = BTreeSet::new();
        self.schema_version == SchemaVersion(1)
            && line(&self.id, 80)
            && self
                .id
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-')
            && self.revision <= 9_007_199_254_740_991
            && line(&self.workspace.0, 256)
            && line(&self.name, 120)
            && !self.goal.is_empty()
            && paragraph(&self.goal, 1200)
            && paragraph(&self.workflow, 2400)
            && self.bots.len() <= 16
            && self.bots.iter().all(|role| {
                role.schema_version == SchemaVersion(1)
                    && line(&role.name, 96)
                    && names.insert(role.name.to_lowercase())
                    && !role.duty.is_empty()
                    && paragraph(&role.duty, 900)
                    && role
                        .since_revision
                        .is_none_or(|v| (1..=self.revision).contains(&v))
                    && role.controls.as_ref().is_none_or(|settings| {
                        settings.schema_version == SchemaVersion(1)
                            && settings.action_limit.is_none_or(|value| value <= 100)
                            && paragraph(&settings.deliverable, 900)
                            && settings.profile.as_ref().is_none_or(|profile| {
                                profile.schema_version == SchemaVersion(1)
                                    && paragraph(&profile.soul, 900)
                                    && paragraph(&profile.preferences, 900)
                            })
                    })
            })
            && self.projects.len() <= 64
            && self
                .projects
                .iter()
                .all(|id| line(id, 256) && projects.insert(id))
    }
}

impl WorkbenchGoalCommand {
    pub fn valid(&self) -> bool {
        self.schema_version == SchemaVersion(1)
            && line(&self.command.0, 256)
            && self.goal.valid()
            && self.goal.revision < 9_007_199_254_740_991
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchAssignmentTarget {
    pub schema_version: SchemaVersion,
    pub id: String,
    pub revision: u64,
    pub bot: Option<String>,
    pub project: Option<String>,
}

impl WorkbenchAssignmentTarget {
    pub fn valid(&self) -> bool {
        self.schema_version == SchemaVersion(1)
            && line(&self.id, 80)
            && self
                .id
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-')
            && (1..=9_007_199_254_740_991).contains(&self.revision)
            && self.bot.as_deref().is_none_or(|name| line(name, 96))
            && self.project.as_deref().is_none_or(|id| line(id, 256))
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchAssignmentCreate {
    pub schema_version: SchemaVersion,
    pub session: WorkbenchSessionCreate,
    pub target: WorkbenchAssignmentTarget,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchAssignment {
    pub schema_version: SchemaVersion,
    pub session: SessionId,
    pub workspace: WorkspaceRef,
    pub target: WorkbenchAssignmentTarget,
    pub submitted: bool,
    pub run: Option<RunId>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchAssignmentList {
    pub schema_version: SchemaVersion,
    pub assignments: Vec<WorkbenchAssignment>,
}
