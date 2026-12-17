use super::*;
#[path = "core_brain.rs"]
mod core_brain;

pub(super) fn prepare(
    fixture: &RuntimeFixture,
    run: &str,
) -> forme_harness::RemoteActionSubmission {
    try_prepare(fixture, run, request(), harness_config()).unwrap()
}

fn try_prepare(
    fixture: &RuntimeFixture,
    run: &str,
    mut run_request: p::RunRequest,
    config: HarnessConfig,
) -> p::Result<forme_harness::RemoteActionSubmission> {
    let snapshot = fixture.runtime.snapshot(p::Scope(SCOPE.into())).unwrap();
    let plan = placement(&fixture.executor, snapshot.authority_epoch);
    fixture
        .runtime
        .configure_executor_candidate(
            candidate(&fixture.executor, &plan, fixture.now),
            plan.clone(),
        )
        .unwrap();
    let action = intent(plan, fixture.now);
    run_request.idempotency_key = Some(p::IdempotencyKey(format!("m4-remote-once:{run}")));
    fixture.runtime.prepare_remote_action(
        p::RunId(run.into()),
        run_request,
        action.clone(),
        &governance(&action, fixture.now),
        &config,
        &FixedCompetenceGate::new(InterventionLevel::L5HighImpact),
        &CompetenceInputs::default(),
    )
}

pub(super) fn approve(
    fixture: &RuntimeFixture,
    submission: &forme_harness::RemoteActionSubmission,
    nonce: &str,
) -> forme_harness::FederationControlResult {
    let command = p::FederatedOwnerCommand::ResolveApproval {
        approval: submission.approval.clone(),
        plan_digest: submission.plan_digest.clone(),
        outcome: p::ApprovalOutcome::Granted,
    };
    fixture
        .runtime
        .apply_owner_command(
            owner_command_envelope(&fixture.owner_client, &command, nonce, fixture.now),
            command,
            fixture.now,
        )
        .unwrap()
}

struct IndependentObservation;

impl RemoteGroundTruthSource for IndependentObservation {
    fn observe(
        &self,
        _: &p::RemotePlacementPlan,
        _: &p::RemoteExecutionLease,
        _: &p::RemoteDriverReceipt,
    ) -> p::Result<Option<RemoteGroundTruth>> {
        Ok(Some(RemoteGroundTruth {
            schema_version: p::M4_SCHEMA_VERSION,
            outcome: p::RemoteReceiptOutcome::Completed,
            result_digest: Some(result_digest()),
            evidence: vec![p::EvidenceRef("observed:1".into())],
            verification: vec![p::EvidenceRef("verification:state".into())],
        }))
    }
}

#[test]
fn remote_bot_rechecks_scope_and_peer_then_only_probes_after_revocation() {
    for revoke_before_dispatch in [true, false] {
        let mut f = core_brain::Fixture::new();
        f.config.owner = p::OwnerPrincipalRef(OWNER.into());
        f.config.workspace = p::WorkspaceRef(SCOPE.into());
        let brain = f.build();
        let fixture = fixture_with_store(brain.services().store.as_ref().clone());
        let transport = Arc::new(RecordingTransport::default());
        fixture.runtime.configure_remote(transport.clone()).unwrap();
        let id = "a".repeat(64);
        let mut req = request();
        req.session = p::SessionRef(format!("session:bot-v1:{id}:{}", "2".repeat(64)));
        let change = |version, destination: &str| {
            let record = p::WorkspaceCharterRecord {
                schema_version: p::SchemaVersion(1),
                workspace: f.config.workspace.clone(),
                version,
                goals: vec![],
                constraints: vec![
                    p::Constraint(format!("bot-run:{id}:{destination}")),
                    p::Constraint(format!("bot-allow:{id}:{CAPABILITY}")),
                ],
                prohibitions: vec![],
                done_contract: None,
                review_cadence: None,
                actor: p::Actor::Owner,
                digest: p::SchemaDigest(String::new()),
            };
            let update = brain
                .prepare_workspace_charter(&f.owner(), record, version)
                .unwrap();
            brain
                .apply_workspace_charter(
                    &f.owner(),
                    p::IdempotencyKey(format!("remote-role:{version}")),
                    update,
                )
                .unwrap();
        };
        let mut config = harness_config();
        config.workspace = p::WorkspaceRef("workspace:other-default".into());
        change(0, "peer:peer:different");
        let wrong = try_prepare(&fixture, "wrong-peer", req.clone(), config.clone());
        assert!(matches!(wrong, Err(p::Error(msg)) if msg.contains("bot restrictions")));
        assert!(event_kinds(&fixture.store, &p::RunId("wrong-peer".into())).is_empty());
        change(1, "peer:peer:executor");
        let run = p::RunId("run:role-recheck".into());
        let submission = try_prepare(&fixture, &run.0, req.clone(), config).unwrap();
        let before = authority_events(&fixture.store, std::slice::from_ref(&run));
        assert!(before.iter().any(|e| matches!(&e.payload,p::EventPayload::SessionBound(x) if x.workspace == f.config.workspace)));
        if revoke_before_dispatch {
            change(2, "blocked");
            let resolve = |outcome, nonce| {
                let command = p::FederatedOwnerCommand::ResolveApproval {
                    approval: submission.approval.clone(),
                    plan_digest: submission.plan_digest.clone(),
                    outcome,
                };
                fixture.runtime.apply_owner_command(
                    owner_command_envelope(&fixture.owner_client, &command, nonce, fixture.now),
                    command,
                    fixture.now,
                )
            };
            assert!(resolve(p::ApprovalOutcome::Granted, "old-approval").is_err());
            assert_eq!(
                before,
                authority_events(&fixture.store, std::slice::from_ref(&run))
            );
            resolve(p::ApprovalOutcome::Denied, "decline").unwrap();
            assert_eq!(transport.dispatches(), 0);
            let kinds = event_kinds(&fixture.store, &run);
            assert!(kinds.contains(&p::EventKind::ActionDenied));
            assert!(!kinds.contains(&p::EventKind::ActionStarted));
        } else {
            approve(&fixture, &submission, "once");
            assert_eq!(transport.dispatches(), 1);
            let claim = forme_store::RemoteDispatchLedger::remote_dispatch_claim(
                &fixture.store,
                &p::RemoteDispatchId("dispatch:intent:m4-remote".into()),
            )
            .unwrap()
            .unwrap();
            assert_eq!(claim.status, p::RemoteDispatchClaimStatus::AlreadyAttempted);
            change(2, "blocked");
            assert!(event_kinds(&fixture.store, &run).contains(&p::EventKind::ActionOutcomeUnknown));
            // The workbench has no pending action in memory. It must recover from
            // the encrypted record written by the original authority.
            let remote = brain.harness().federation_runtime();
            remote.configure_remote(transport.clone()).unwrap();
            let check = p::WorkbenchRemoteCheck {
                schema_version: p::SchemaVersion(1),
                command: p::IdempotencyKey("check:original".into()),
                run: run.clone(),
                session: p::SessionId(req.session.0),
                workspace: f.config.workspace.clone(),
                intent: p::ActionId("intent:m4-remote".into()),
                lease: claim.lease,
            };
            let verify = |c| brain.check_workbench_remote(&f.owner(), c);
            let prior = authority_events(&fixture.store, std::slice::from_ref(&run));
            let summary = || {
                forme_harness::GatewayControl::run_summary(brain.harness().as_ref(), run.clone())
                    .unwrap()
            };
            let waiting = summary();
            assert_eq!(waiting.status, p::RunStatus::Waiting);
            assert!(brain
                .check_workbench_remote(&p::VerifiedPrincipal("other".into()), check.clone())
                .is_err());
            assert!(verify(check.clone()).is_err());
            remote
                .configure_ground_truth(Arc::new(MismatchedGroundTruth))
                .unwrap();
            assert!(verify(check.clone()).is_err());
            remote
                .configure_ground_truth(Arc::new(IndependentObservation))
                .unwrap();
            for wrong in [
                p::WorkbenchRemoteCheck {
                    run: p::RunId("another".into()),
                    ..check.clone()
                },
                p::WorkbenchRemoteCheck {
                    session: p::SessionId("another".into()),
                    ..check.clone()
                },
                p::WorkbenchRemoteCheck {
                    workspace: p::WorkspaceRef("another".into()),
                    ..check.clone()
                },
                p::WorkbenchRemoteCheck {
                    intent: p::ActionId("another".into()),
                    ..check.clone()
                },
                p::WorkbenchRemoteCheck {
                    lease: p::RemoteExecutionLeaseRef("another".into()),
                    ..check.clone()
                },
            ] {
                assert!(verify(wrong).is_err());
            }
            assert_eq!(
                prior,
                authority_events(&fixture.store, std::slice::from_ref(&run))
            );
            let result = verify(check.clone()).unwrap();
            assert_eq!(result.check, check);
            assert!(result.last_stream_seq > prior.last().unwrap().stream_seq);
            assert_eq!(verify(check).unwrap(), result);
            assert_eq!(transport.dispatches(), 1);
            let finished = summary();
            assert_eq!(finished.status, p::RunStatus::Complete);
            assert_eq!(finished.last_stream_seq, result.last_stream_seq);
            if std::env::var("FORME_VERIFY_REMOTE_EVENTS").as_deref() == Ok("1") {
                let after = authority_events(&fixture.store, std::slice::from_ref(&run));
                let value = serde_json::json!({
                    "before": {"run": waiting, "events": prior},
                    "after": {"run": finished, "events": after},
                    "observation": result,
                    "dispatches": transport.dispatches()
                });
                println!("FORME_REMOTE_EVENTS={value}");
            }
            assert_subsequence(
                &event_kinds(&fixture.store, &run),
                &[
                    p::EventKind::ActionStarted,
                    p::EventKind::ActionOutcomeUnknown,
                    p::EventKind::ActionCompleted,
                    p::EventKind::VerificationFinished,
                    p::EventKind::RunComplete,
                ],
            );
        }
    }
}
