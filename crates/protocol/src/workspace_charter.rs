//! Executable, fail-closed workspace constraints. Legacy charter DTOs remain
//! readable; production commands opt into this bounded control grammar.
use std::collections::{BTreeMap, BTreeSet};

use crate::*;
mod bot;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CharterRules {
    pub denied: BTreeSet<CapabilityRef>,
    pub allowed: BTreeSet<CapabilityRef>,
    pub scope: Option<Scope>,
    pub max_nodes: Option<usize>,
    pub require_review: bool,
    pub read_only: bool,
    pub queue: Option<(usize, u64)>,
    pub priorities: BTreeMap<String, u8>,
    bots: bot::BotRules,
}

impl CharterRules {
    pub fn parse(charter: &WorkspaceCharterRecord) -> Result<Self> {
        charter.validate()?;
        if charter.constraints.is_empty() && charter.prohibitions.is_empty() {
            return Err(Error(
                "workspace charter needs an executable constraint".into(),
            ));
        }
        if charter.constraints.len() + charter.prohibitions.len() > 64 {
            return Err(Error("workspace charter exceeds the rule bound".into()));
        }
        let mut rules = Self::default();
        for (rule, prohibition) in charter
            .constraints
            .iter()
            .map(|r| (r, false))
            .chain(charter.prohibitions.iter().map(|r| (r, true)))
        {
            if rule.0.len() > 512 {
                return Err(Error("workspace rule is too long".into()));
            }
            match rule.0.as_str() {
                "read-only" => rules.read_only = true,
                "require-review" if !prohibition => rules.require_review = true,
                value if !prohibition && value.starts_with("bot-") => rules.bots.insert(value)?,
                value if !prohibition && value.starts_with("queue:") => {
                    let (slots, units) = value[6..]
                        .split_once(':')
                        .ok_or_else(|| Error("incomplete project queue limits".into()))?;
                    let limits = (quantity(slots, 16)? as usize, quantity(units, 1_000_000)?);
                    if rules.queue.replace(limits).is_some() {
                        return Err(Error("duplicate project queue limits".into()));
                    }
                }
                value if !prohibition && value.starts_with("priority:") => {
                    let (level, project) = value[9..]
                        .split_once(':')
                        .ok_or_else(|| Error("missing priority project".into()))?;
                    if rules
                        .priorities
                        .insert(nonempty(project)?, quantity(level, 5)? as u8)
                        .is_some()
                    {
                        return Err(Error("duplicate project priority".into()));
                    }
                }
                value if value.starts_with("deny-capability:") => {
                    rules.denied.insert(CapabilityRef(nonempty(&value[16..])?));
                }
                value if !prohibition && value.starts_with("allow-capability:") => {
                    rules.allowed.insert(CapabilityRef(nonempty(&value[17..])?));
                }
                value if !prohibition && value.starts_with("scope:") => {
                    let scope = Scope(nonempty(&value[6..])?);
                    if !charter_scope_contains(&Scope(charter.workspace.0.clone()), &scope)
                        || rules.scope.replace(scope).is_some()
                    {
                        return Err(Error(
                            "workspace scope rule widens or duplicates its boundary".into(),
                        ));
                    }
                }
                value if !prohibition && value.starts_with("max-nodes:") => {
                    let max = value[10..]
                        .parse::<usize>()
                        .ok()
                        .filter(|n| (1..=32).contains(n))
                        .ok_or_else(|| Error("workspace route node bound is invalid".into()))?;
                    if rules.max_nodes.replace(max).is_some() {
                        return Err(Error("workspace node bound is duplicated".into()));
                    }
                }
                _ => {
                    return Err(Error(
                        "workspace rule has no supported enforcement semantics".into(),
                    ))
                }
            }
        }
        rules.bots.validate()?;
        Ok(rules)
    }

    pub fn queue_order<'a>(&self, project: &'a WorkspaceProject) -> (u8, Timestamp, &'a str) {
        (
            5 - self
                .priorities
                .get(&project.reference)
                .copied()
                .unwrap_or(3),
            project.deadline.unwrap_or(Timestamp::MAX),
            &project.reference,
        )
    }

    /// A route keeps its reservation until the last checkpoint is durable.
    pub fn queue_hold(
        &self,
        ledger: &OrchestrationLedger,
        project: &WorkspaceProject,
    ) -> Option<&'static str> {
        let (mut slots, mut units) = self.queue?;
        for route in ledger.routes.values() {
            if route.closed && !route.has_inflight() && route.checkpointed {
                continue;
            }
            let Some(active) = ledger.projects.get(&route.declaration.project) else {
                return Some("queue-unknown-project");
            };
            if active.workspace != project.workspace {
                continue;
            }
            slots = slots.saturating_sub(1);
            units = units.saturating_sub(route.declaration.budget_units);
            let scope = &route.declaration.main.scope;
            if charter_scope_contains(scope, &project.scope)
                || charter_scope_contains(&project.scope, scope)
            {
                return Some("queue-scope");
            }
        }
        if slots == 0 {
            Some("queue-slots")
        } else if project.budget_units > units {
            Some("queue-budget")
        } else {
            None
        }
    }

    pub fn permits_capability(&self, capability: &CapabilityRef) -> bool {
        !self.denied.contains(capability)
            && (self.allowed.is_empty() || self.allowed.contains(capability))
    }

    pub fn check_action(&self, action: &ActionIntent) -> Result<()> {
        if !self.permits_capability(&action.capability_ref)
            || self
                .scope
                .as_ref()
                .is_some_and(|scope| !charter_scope_contains(scope, &action.scope))
            || (self.read_only
                && !matches!(
                    action.action_type,
                    ActionType::Observe | ActionType::Analyze | ActionType::Prepare
                ))
        {
            return Err(Error("workspace charter denies the final action".into()));
        }
        Ok(())
    }
}

pub fn charter_scope_contains(parent: &Scope, child: &Scope) -> bool {
    parent == child
        || child
            .0
            .strip_prefix(&parent.0)
            .is_some_and(|tail| tail.starts_with('/') || tail.starts_with(':'))
}

fn quantity(value: &str, max: u64) -> Result<u64> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| (1..=max).contains(n) && value == n.to_string())
        .ok_or_else(|| Error("invalid project queue limit".into()))
}

fn nonempty(value: &str) -> Result<String> {
    if value.trim().is_empty() || value.trim() != value {
        Err(Error(
            "workspace rule argument is empty or noncanonical".into(),
        ))
    } else {
        Ok(value.to_owned())
    }
}
