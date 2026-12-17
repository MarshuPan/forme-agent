//! Only the original authority can reconcile an already attempted remote action.
use super::*;
use crate::FederationGatewayControl;
use forme_store::{FederationRuntimeLedger, RemoteDispatchLedger};

fn mismatch() -> p::Error {
    p::Error("remote check does not match an attempted operation".into())
}

impl ProductionRuntime {
    pub fn check_workbench_remote(
        &self,
        owner: &p::VerifiedPrincipal,
        check: p::WorkbenchRemoteCheck,
    ) -> p::Result<p::WorkbenchRemoteObservation> {
        let _guard = self.data_read_guard()?;
        self.require_brain_owner(owner)?;
        check.validate()?;
        let services = self.services();
        let store = &services.store;
        let recovery = store.remote_recovery(&check.run)?.ok_or_else(mismatch)?;
        recovery.validate()?;
        let lease = &recovery.lease;
        let read = || {
            store
                .read_run(check.run.clone())
                .collect::<p::Result<Vec<_>>>()
        };
        let events = read()?;
        let summary = crate::run_summary_from_events(check.run.clone(), &events)?;
        if recovery.run != check.run
            || summary.session != check.session
            || summary.workspace.as_ref() != Some(&check.workspace)
            || summary.source != recovery.source
            || check.intent != lease.intent
            || check.lease != lease.lease
        {
            return Err(mismatch());
        }
        let claim = store
            .remote_dispatch_claim(&lease.dispatch)?
            .ok_or_else(mismatch)?;
        if claim.lease != check.lease
            || claim.plan_digest != lease.plan_digest
            || claim.dispatch != lease.dispatch
            || claim.authority_epoch != lease.authority_epoch
            || claim.status != p::RemoteDispatchClaimStatus::AlreadyAttempted
        {
            return Err(mismatch());
        }
        let mut planned = false;
        let mut started = false;
        let mut unknown = false;
        let mut resolved = false;
        for e in &events {
            match &e.payload {
                p::EventPayload::ActionPlanned(x) if x.intent_id == check.intent => {
                    if planned
                        || x.backend != p::BackendKind::Remote
                        || x.scope != recovery.intent.scope
                        || x.plan_digest != lease.plan_digest
                        || x.remote_placement.as_ref() != Some(&lease.placement)
                    {
                        return Err(mismatch());
                    }
                    planned = true;
                }
                p::EventPayload::ActionStarted(x) if x.intent_id == check.intent => {
                    if !planned
                        || started
                        || x.backend != p::BackendKind::Remote
                        || x.scope != recovery.intent.scope
                        || x.remote_lease.as_ref() != Some(&check.lease)
                    {
                        return Err(mismatch());
                    }
                    started = true;
                }
                p::EventPayload::ActionOutcomeUnknown(x) if x.intent_id == check.intent => {
                    if !started || unknown || x.remote_lease.as_ref() != Some(&check.lease) {
                        return Err(mismatch());
                    }
                    unknown = true;
                }
                p::EventPayload::ActionCompleted(x) if x.intent_id == check.intent => {
                    resolved = true
                }
                p::EventPayload::ActionCancelled(x) if x.intent_id == check.intent => {
                    resolved = true
                }
                p::EventPayload::ActionFailed(x) if x.intent_id == check.intent => resolved = true,
                _ => {}
            }
        }
        if !unknown {
            return Err(mismatch());
        }
        let mut last_stream_seq = summary.last_stream_seq;
        if !resolved && summary.status == p::RunStatus::Waiting {
            self.harness()
                .recover_federated_remote_action(&check.run)
                .map_err(|_| p::Error("remote receipt remains unverified".into()))?;
            last_stream_seq =
                crate::run_summary_from_events(check.run.clone(), &read()?)?.last_stream_seq;
        }
        Ok(p::WorkbenchRemoteObservation {
            schema_version: p::SchemaVersion(1),
            check,
            last_stream_seq,
        })
    }
}
