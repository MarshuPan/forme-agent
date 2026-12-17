//! Durable, restrictive bounds for generated user runs. RunAccepted keeps the
//! original idempotency key, so changing a limit cannot create another run.
use forme_protocol as p;

const PREFIX: &str = "run:bounded-v1:";

pub(super) fn issued_run(id: p::RunId, source: p::Source, limit: Option<u64>) -> p::RunId {
    match (source, limit) {
        (p::Source::UserTurn, Some(value)) => p::RunId(format!("{PREFIX}{value}:{}", id.0)),
        _ => id,
    }
}

pub(crate) fn recover_budget(
    run: &p::RunId,
    source: p::Source,
    events: &[p::Event],
) -> p::Result<(Option<p::Budget>, Option<u64>)> {
    let Some(binding) = run.0.strip_prefix(PREFIX) else {
        return Ok((None, None));
    };
    let invalid = || p::Error("invalid bounded user run".into());
    let (raw, issued) = binding.split_once(":run:").ok_or_else(invalid)?;
    let limit = raw.parse::<u64>().map_err(|_| invalid())?;
    let valid_id = issued
        .split_once(':')
        .is_some_and(|(time, seq)| time.parse::<u128>().is_ok() && seq.parse::<u64>().is_ok());
    if source != p::Source::UserTurn || limit.to_string() != raw || !valid_id {
        return Err(invalid());
    }
    let planned = events
        .iter()
        .filter(|e| e.kind == p::EventKind::ActionPlanned)
        .count() as u64;
    Ok((
        Some(p::Budget(format!("units:{limit}"))),
        Some(limit.saturating_sub(planned)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn planned_actions_consume_budget_even_when_completion_is_unknown() {
        let user = p::Source::UserTurn;
        for (limit, expected) in [(3, 1), (2, 0), (1, 0)] {
            let run = issued_run(p::RunId("run:1729:2".into()), user, Some(limit));
            let events = ["a", "b"].map(|id| {
                p::Event::new(
                    p::EventId(id.into()),
                    run.clone(),
                    None,
                    p::EventPayload::ActionPlanned(p::ActionPlannedPayload {
                        intent_id: p::ActionId(id.into()),
                        plan_digest: p::PlanDigest(id.into()),
                        backend: p::BackendKind::Computer,
                        expected_effect: p::ExpectedEffect::Internal,
                        source: user,
                        scope: p::Scope("work".into()),
                        approval_ref: None,
                        remote_placement: None,
                    }),
                    p::SchemaVersion(1),
                    1,
                    crate::internal_provenance(p::Source::Internal),
                )
            });
            assert_eq!(
                recover_budget(&run, user, &events).unwrap().1,
                Some(expected)
            );
        }
    }

    #[test]
    fn bounded_user_runs_survive_recovery_and_reject_invalid_markers() {
        let user = p::Source::UserTurn;
        let id = p::RunId("run:1729:1".into());
        for value in [0, 1, u64::MAX] {
            let issued = issued_run(id.clone(), user, Some(value));
            assert_eq!(recover_budget(&issued, user, &[]).unwrap().1, Some(value));
            assert!(recover_budget(&issued, p::Source::Internal, &[]).is_err());
        }
        assert_eq!(issued_run(id.clone(), user, None), id);
        assert_eq!(recover_budget(&id, user, &[]).unwrap(), (None, None));
        assert!(recover_budget(&p::RunId(format!("{PREFIX}oops:run:1")), user, &[]).is_err());
    }
}
