#[path = "support/core_brain.rs"]
mod support;
use forme_harness::*;
use forme_protocol as p;
use std::sync::atomic::Ordering;
use support::*;

fn weekly(scope: &str, number: u8, at: i64) -> p::ScheduleCommand {
    let v = p::SchemaVersion(1);
    let budget = p::Budget("units:0".into());
    let end = at + 3_600_000;
    p::ScheduleCommand {
        schema_version: v,
        session: p::SessionId("weekly-editor".into()),
        intention: p::ProspectiveIntention {
            schema_version: v,
            id: p::IntentionId(format!("bot-plan:weeks-{number}")),
            source: p::IntentionSource::DeferredProposal,
            trigger: p::IntentionTrigger::At(at),
            state: p::IntentionState::Pending,
            seed: p::SeedRef("Review progress in the editorial workspace".into()),
            expires_at: Some(end),
            provenance: p::Provenance {
                source: p::Source::UserTurn,
                actor: p::Actor::Owner,
                trust_tier: p::TrustTier::OwnerInput,
                caused_by: None,
            },
        },
        envelope: p::AutonomyEnvelope {
            schema_version: v,
            scope: p::Scope(scope.into()),
            capability: p::CapabilitySet {
                schema_version: v,
                capabilities: vec![],
                permissions: vec![],
            },
            action_type: vec![p::ActionType::Analyze],
            risk_limit: p::Risk::Low,
            approval_rule: p::ApprovalRule::Deny,
            budget: budget.clone(),
            timebox: p::Timebox {
                schema_version: v,
                starts_at: at,
                expires_at: end,
                max_turns: 1,
            },
            rollback: p::RollbackReq {
                schema_version: v,
                required: false,
                boundary: None,
            },
        },
        budget,
    }
}

#[test]
fn scheduler_restarts_and_processes_only_eligible_weeks_once() {
    let mut f = Fixture::new();
    f.config.scheduler_enabled = true;
    let start;
    let week = 7 * 86_400_000;
    let run_tick = |runtime: &ProductionRuntime, at, expected| {
        let h = runtime.harness();
        let report = SchedulerService::tick(h.as_ref(), at).unwrap();
        assert_eq!(report.started_runs.len(), expected, "{report:?}");
        for run in report.started_runs {
            h.wait(run).unwrap();
        }
        let repeat = SchedulerService::tick(h.as_ref(), at + 1).unwrap();
        assert!(repeat.started_runs.is_empty());
    };
    {
        let runtime = f.build();
        start = now();
        let h = runtime.harness();
        let scope = &f.config.workspace.0;
        for i in 0..4 {
            SchedulerGatewayControl::schedule(
                h.as_ref(),
                weekly(scope, i + 1, start + i64::from(i) * week),
            )
            .unwrap();
        }
        SchedulerService::cancel(
            h.as_ref(),
            p::IntentionId("bot-plan:weeks-2".into()),
            p::Actor::Owner,
        )
        .unwrap();
        run_tick(&runtime, start + 1, 1);
    }
    let runtime = f.build();
    run_tick(&runtime, start + week, 0);
    run_tick(&runtime, start + week * 2 + 3_600_002, 0);
    run_tick(&runtime, start + week * 3, 1);
    let jobs = SchedulerGatewayControl::list_jobs(runtime.harness().as_ref()).unwrap();
    use p::IntentionState::*;
    assert_eq!(
        jobs.iter().map(|j| j.intention.state).collect::<Vec<_>>(),
        vec![Done, Cancelled, Expired, Done]
    );
    assert!(jobs[1].run.is_none() && jobs[2].run.is_none());
    for i in [0, 3] {
        assert_eq!(jobs[i].run_status, Some(p::RunStatus::Complete));
    }
    assert_eq!(f.calls.load(Ordering::SeqCst), 2);
}
