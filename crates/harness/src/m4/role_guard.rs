//! Recheck the same actor and chosen peer when delayed approval arrives.
use super::*;
use forme_store::{BrainAggregateKind, BrainAuthorityStore};

impl FederatedHarnessRuntime {
    // The federation ingress has no Web identity DB. Resolve explicit session
    // restrictions from the current owner charters, never from turn text.
    pub(super) fn remote_workspace(
        &self,
        default: &p::WorkspaceRef,
        request: &p::RunRequest,
        intent: &p::ActionIntent,
    ) -> p::Result<p::WorkspaceRef> {
        let session = &request.session.0;
        if !session.starts_with("session:bot-v1:") && !session.starts_with("session:sha256:") {
            return Ok(default.clone());
        }
        let mut selected = None;
        if let Some(authority) = self.store.brain_authority()? {
            let stream = authority
                .aggregates
                .get(&BrainAggregateKind::Charter)
                .ok_or_else(|| p::Error("missing charter authority".into()))?;
            let mut scopes = BTreeSet::new();
            for event in self.store.read_run(stream.clone()) {
                if let p::EventPayload::WorkspaceCharterChanged(change) = event?.payload {
                    scopes.insert(change.charter.workspace.0);
                }
            }
            for name in scopes {
                let workspace = p::WorkspaceRef(name);
                let charter = self
                    .store
                    .workspace_charter(&workspace)?
                    .ok_or_else(|| p::Error("missing workspace projection".into()))?;
                if p::CharterRules::parse(&charter)?.restricts_bot_session(session)
                    && selected.replace(workspace).is_some()
                {
                    return Err(p::Error("ambiguous remote role workspace".into()));
                }
            }
        }
        let workspace = selected.unwrap_or_else(|| default.clone());
        if !p::charter_scope_contains(&p::Scope(workspace.0.clone()), &intent.scope) {
            return Err(p::Error(
                "remote intent is outside the bot workspace".into(),
            ));
        }
        Ok(workspace)
    }

    pub(super) fn check_remote_boundary(
        &self,
        workspace: &p::WorkspaceRef,
        request: &p::RunRequest,
        intent: &p::ActionIntent,
        peer: &p::FederatedPeerRef,
    ) -> p::Result<()> {
        if self.remote_workspace(workspace, request, intent)? != *workspace {
            return Err(p::Error("remote role workspace has changed".into()));
        }
        let rules = self
            .store
            .workspace_charter(workspace)?
            .as_ref()
            .map(p::CharterRules::parse)
            .transpose()?
            .unwrap_or_default();
        rules.check_action(intent)?;
        if !rules.permits_bot_action(&request.session.0, &intent.capability_ref, Some(peer)) {
            return Err(p::Error(
                "current bot restrictions block remote dispatch".into(),
            ));
        }
        Ok(())
    }

    pub(super) fn recheck_before_lease(&self, run: &p::RunId) -> p::Result<()> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| p::Error("remote action state is unavailable".into()))?;
        let action = pending
            .get_mut(run)
            .ok_or_else(|| p::Error("missing remote approval".into()))?;
        if let Err(error) = self.check_remote_boundary(
            &action.workspace,
            &action.request,
            &action.intent,
            &action.placement.executor,
        ) {
            action.terminal = true;
            self.append(
                run.clone(),
                p::EventPayload::ActionDenied(p::ActionDeniedPayload {
                    intent_id: action.intent.intent_id.clone(),
                    reason: p::ReasonRef("remote authority changed before dispatch".into()),
                }),
                internal_provenance(action.request.source),
            )?;
            self.append_run_aborted(
                run,
                action.request.source,
                "remote authority changed before dispatch",
            )?;
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn preflight_remote(
        &self,
        approval_id: &p::ApprovalId,
        plan_digest: &p::PlanDigest,
        outcome: p::ApprovalOutcome,
        now: p::Timestamp,
    ) -> p::Result<()> {
        let (preflight_intent, preflight_placement, preflight_snapshot) = {
            let pending = self
                .pending
                .lock()
                .map_err(|_| p::Error("remote action state is unavailable".into()))?;
            let action = pending
                .values()
                .find(|action| &action.ticket.0 == approval_id)
                .ok_or_else(|| p::Error("remote approval is not pending".into()))?;
            if action.terminal || &action.plan.digest != plan_digest || action.lease.is_some() {
                return Err(p::Error(
                    "remote approval no longer matches its plan".into(),
                ));
            }
            if outcome == p::ApprovalOutcome::Granted {
                self.check_remote_boundary(
                    &action.workspace,
                    &action.request,
                    &action.intent,
                    &action.placement.executor,
                )?;
            }
            (
                action.intent.clone(),
                action.placement.clone(),
                action.snapshot.clone(),
            )
        };
        let preflight_peer = self
            .peer(&preflight_placement.executor)?
            .ok_or_else(|| p::Error("remote executor disappeared before approval".into()))?;
        validate_remote_peer(
            &preflight_peer,
            &preflight_snapshot,
            &preflight_placement,
            &preflight_intent,
            now,
        )?;
        let live_snapshot = self.snapshot(preflight_intent.scope.clone())?;
        if live_snapshot.digest != preflight_snapshot.digest
            || live_snapshot.authority_epoch != preflight_placement.authority_epoch
        {
            return Err(p::Error(
                "federation snapshot changed before approval consumption".into(),
            ));
        }

        Ok(())
    }
}
