#[path = "support/core_brain.rs"]
mod support;
use forme_harness::*;
use forme_protocol as p;
use std::sync::atomic::Ordering;
use support::*;

fn charter(f: &Fixture) -> p::WorkspaceCharterRecord {
    p::WorkspaceCharterRecord {
        schema_version: p::SchemaVersion(1),
        workspace: f.config.workspace.clone(),
        version: 1,
        goals: vec![],
        constraints: [
            "max-nodes:8",
            "queue:3:16",
            "priority:5:project:9",
            "priority:4:project:8",
        ]
        .into_iter()
        .map(|s| p::Constraint(s.into()))
        .collect(),
        prohibitions: vec![],
        done_contract: None,
        review_cadence: Some(p::DurationMs(86_400_000)),
        actor: p::Actor::Owner,
        digest: p::SchemaDigest(String::new()),
    }
}

fn game(f: &Fixture, index: usize) -> p::WorkspaceProject {
    let scope = if index == 8 {
        "9/art".to_owned()
    } else {
        index.to_string()
    };
    p::WorkspaceProject {
        schema_version: p::SchemaVersion(1),
        reference: format!("project:{index}"),
        workspace: f.config.workspace.clone(),
        goal: p::GoalRef(format!("game:{index}")),
        done: p::DoneContractRef(format!("done:game:{index}")),
        summary: format!("Review the play test for game {index}"),
        signature: p::TaskSignature {
            schema_version: p::SchemaVersion(1),
            partition: p::TaskPartition::Whole,
            dependency: p::TaskDependency::Independent,
            verification: p::TaskVerification::SelfCheck,
            clarity: p::TaskClarity::Clear,
            extent: p::TaskExtent::Single,
            reversibility: p::TaskReversibility::LowRiskReversible,
            anchors: vec![],
        },
        requirements: vec![p::RouteRequirement::OutputContains("verified".into())],
        scope: p::Scope(format!("{}/{}", f.config.workspace.0, scope)),
        capabilities: vec![],
        model: p::ModelProfileRef("model:core-b".into()),
        budget_units: 8,
        node_units: 2,
        cadence_ms: 86_400_000,
        deadline: (index == 6).then(|| now() + 43_200_000),
    }
}

#[test]
fn ten_projects_keep_priority_deadline_budget_and_scope_through_restart() {
    let f = Fixture::new();
    let runtime = f.build();
    let owner = f.owner();
    let change = runtime
        .prepare_workspace_charter(&owner, charter(&f), 0)
        .unwrap();
    runtime
        .apply_workspace_charter(&owner, p::IdempotencyKey("games".into()), change)
        .unwrap();
    for index in 0..10 {
        runtime
            .register_project(
                &owner,
                p::IdempotencyKey(format!("game-{index}")),
                game(&f, index),
            )
            .unwrap();
    }
    let t = now() + 100;
    let tick = runtime.cognitive_tick_at(t).unwrap();
    assert!(matches!(tick, CognitiveTickOutcome::Ran(r) if !r.failed()));
    let ledger = runtime.orchestration_state(&owner).unwrap();
    assert_eq!(ledger.projects.len(), 10);
    let mut active = ledger
        .routes
        .values()
        .map(|r| &r.declaration)
        .collect::<Vec<_>>();
    active.sort_by_key(|r| &r.project);
    assert_eq!(active.len(), 2);
    assert_eq!(active[0].project, "project:6");
    assert_eq!(active[1].project, "project:9");
    assert_ne!(active[0].parent, active[1].parent);
    assert_ne!(active[0].main.scope, active[1].main.scope);
    let status = runtime.workspace_control_snapshot(&owner).unwrap();
    let holds = |key: &str| {
        &status
            .projects
            .iter()
            .find(|p| p.project == key)
            .unwrap()
            .reasons
    };
    assert!(holds("project:8").iter().any(|s| s == "queue-scope"));
    assert!(holds("project:0").iter().any(|s| s == "queue-budget"));
    let mut updated = charter(&f);
    updated.constraints[1] = p::Constraint("queue:2:80".into());
    updated.refresh_digest().unwrap();
    let rules = p::CharterRules::parse(&updated).unwrap();
    assert_eq!(rules.queue_hold(&ledger, &game(&f, 0)), Some("queue-slots"));
    assert_eq!(f.calls.load(Ordering::SeqCst), 0);
    drop(runtime);
    let restarted = f.build();
    let before = restarted.orchestration_state(&owner).unwrap();
    assert_eq!(ledger, before);
    assert!(restarted
        .plan_project_route(
            &owner,
            p::IdempotencyKey("overflow".into()),
            "project:1",
            game(&f, 1).signature,
            p::canonical_digest(&"new input").unwrap(),
            now()
        )
        .is_err());
    restarted.cognitive_tick_at(t + 60_000).unwrap();
    assert_eq!(
        restarted.orchestration_state(&owner).unwrap().routes.len(),
        2
    );
    assert_eq!(f.calls.load(Ordering::SeqCst), 0);
    *f.answer.lock().unwrap() = "verified".into();
    std::thread::scope(|scope| {
        for row in &active {
            scope.spawn(|| {
                restarted.execute_project_route(&owner, &row.route).unwrap();
            });
        }
    });
    let finished = restarted.orchestration_state(&owner).unwrap();
    for row in active {
        assert_eq!(finished.checkpoints[&row.project].route, row.route);
        assert!(finished.routes[&row.route].checkpointed);
    }
    assert_eq!(finished.checkpoints.len(), 2);
    assert_eq!(f.calls.load(Ordering::SeqCst), 2);
    let next = restarted.workspace_control_snapshot(&owner).unwrap();
    let waiting = next
        .projects
        .iter()
        .find(|p| p.project == "project:8")
        .unwrap();
    assert!(!waiting.reasons.iter().any(|r| r.starts_with("queue-")));
    *f.answer.lock().unwrap() = "[]".into();
    let next_tick = restarted.cognitive_tick_at(t + 120_000).unwrap();
    assert!(
        matches!(next_tick,CognitiveTickOutcome::Ran(ref r) if !r.failed()),
        "{next_tick:?}"
    );
    let released = restarted.orchestration_state(&owner).unwrap();
    assert!(released
        .routes
        .values()
        .any(|route| route.declaration.project == "project:8"));
    let log = events(&restarted);
    for route in released.routes.values() {
        let parent = &route.declaration.parent;
        let executed = finished.routes.contains_key(&route.declaration.route);
        let calls = log
            .iter()
            .filter(|event| {
                event.kind == p::EventKind::ModelCallStarted
                    && (event.run_id == *parent
                        || event.run_id.0.starts_with(&format!("child:{}:", parent.0)))
            })
            .count();
        assert_eq!(calls, usize::from(executed), "{parent:?}");
        if !executed {
            assert!(!log
                .iter()
                .any(|event| event.kind == p::EventKind::ActionStarted && event.run_id == *parent));
        }
    }
    let mut ledger = released;
    for batch in 2..=5 {
        let ready: Vec<_> = ledger
            .routes
            .values()
            .filter(|r| !r.closed)
            .map(|r| &r.declaration)
            .collect();
        assert_eq!(ready.len(), 2, "batch {batch}");
        assert_eq!(ready.iter().map(|r| r.budget_units).sum::<u64>(), 16);
        for r in &ready {
            assert!(
                !ledger.checkpoints.contains_key(&r.project),
                "unexpected replan {}",
                r.project
            );
            assert_eq!(r.main.scope, ledger.projects[&r.project].scope);
        }
        let old = ledger.checkpoints.clone();
        *f.answer.lock().unwrap() = format!("verified batch {batch}");
        std::thread::scope(|pool| {
            for r in &ready {
                pool.spawn(|| {
                    let result = restarted.execute_project_route(&owner, &r.route).unwrap();
                    assert_eq!(result.status, p::WorkRouteStatus::Completed);
                });
            }
        });
        let state = restarted.orchestration_state(&owner).unwrap();
        assert_eq!(state.checkpoints.len(), batch as usize * 2);
        for (project, checkpoint) in old {
            assert_eq!(state.checkpoints[&project], checkpoint);
        }
        for r in ready {
            assert_eq!(state.checkpoints[&r.project].route, r.route);
            assert!(state.routes[&r.route].checkpointed);
        }
        if batch < 5 {
            *f.answer.lock().unwrap() = "[]".into();
            let tick = restarted
                .cognitive_tick_at(t + (batch + 1) * 60_000)
                .unwrap();
            assert!(
                matches!(tick,CognitiveTickOutcome::Ran(ref r) if !r.failed()),
                "{tick:?}"
            );
        }
        ledger = restarted.orchestration_state(&owner).unwrap();
    }
    assert_eq!(ledger.routes.len(), 10);
    let log = events(&restarted);
    let mut parents = std::collections::BTreeSet::new();
    for route in ledger.routes.values() {
        let parent = &route.declaration.parent;
        assert!(parents.insert(parent));
        assert_eq!(
            log.iter()
                .filter(|e| e.kind == p::EventKind::ModelCallStarted && e.run_id == *parent)
                .count(),
            1
        );
        assert!(route.closed && route.checkpointed && !route.has_inflight());
    }
    assert!(!log.iter().any(|e| e.kind == p::EventKind::ActionStarted));
    drop(restarted);
    assert_eq!(f.build().orchestration_state(&owner).unwrap(), ledger);
}

#[test]
fn invalid_queues_do_not_silently_remove_limits() {
    let f = Fixture::new();
    for rule in [
        "queue:0:32",
        "queue:17:1",
        "queue:1:01",
        "queue:1:0",
        "priority:0:p",
        "priority:6:p",
        "priority:4:project:9",
        "priority:3:",
        "priority:04:p",
    ] {
        let mut c = charter(&f);
        c.constraints[1] = p::Constraint(rule.into());
        c.refresh_digest().unwrap();
        assert!(p::CharterRules::parse(&c).is_err(), "{rule}");
    }
}
