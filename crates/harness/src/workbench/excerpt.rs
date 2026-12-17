//! Explicit owner excerpts from committed reports, without mutating the source run.
use super::*;

const PREFIX: &str = "workbench-excerpt-v1|";

pub(super) fn attach_origins(items: &mut [p::WorkbenchItem], events: &[p::Event]) {
    let completed: BTreeMap<_, _> = events
        .iter()
        .filter(|e| e.kind == p::EventKind::RunComplete)
        .map(|e| (&e.event_id, &e.run_id))
        .collect();
    let origins: BTreeMap<_, _> = events
        .iter()
        .filter(|e| {
            e.event_id.0.starts_with("report-excerpt:")
                && e.provenance.actor == p::Actor::Owner
                && e.provenance.source == p::Source::OwnerControl
                && e.provenance.trust_tier == p::TrustTier::OwnerInput
        })
        .filter_map(|e| {
            Some((
                &e.event_id,
                *completed.get(e.provenance.caused_by.as_ref()?)?,
            ))
        })
        .collect();
    for item in items {
        if let Some(origin) = origins.get(&item.event) {
            item.origin_run = Some((*origin).clone());
            if item.kind == p::WorkbenchItemKind::Candidate {
                if let Some(statement) = item.summary.splitn(4, '|').nth(3) {
                    item.summary = statement.replace("%7C", "|").replace("%25", "%");
                }
            }
        }
    }
}

impl ProductionRuntime {
    pub fn submit_workbench_excerpt(
        &self,
        owner: &p::VerifiedPrincipal,
        command: p::WorkbenchExcerptCommand,
    ) -> p::Result<p::WorkbenchCorrectionReceipt> {
        let _data = self.data_read_guard()?;
        self.require_brain_owner(owner)?;
        command.validate()?;
        let services = self.services();
        let store = &services.store;
        let aggregate = services.aggregates.memory_cognition.clone();
        let key = p::canonical_digest(&(owner, &command.command))?;
        let binding = p::canonical_digest(&(owner, &command))?;
        let event_id = |step: &str| p::EventId(format!("report-excerpt:{}:{step}", key.0));
        let candidate = p::CandidateId(format!("report-candidate:{}", key.0));
        let receipt = p::WorkbenchCorrectionReceipt {
            schema_version: p::SchemaVersion(1),
            command: command.command.clone(),
            binding: binding.clone(),
            status: p::WorkbenchCommandStatus::Confirmed,
            event: event_id("receipt"),
            candidate: candidate.clone(),
        };
        let token = format!("{PREFIX}{}", binding.0);
        let previous = || -> p::Result<bool> {
            for e in store.read_run(aggregate.clone()) {
                let e = e?;
                if e.event_id == receipt.event {
                    if e.provenance.actor != p::Actor::Owner
                        || !matches!(e.payload,p::EventPayload::MemoryMaintenanceApplied(p) if p.deltas_ref.0==token)
                    {
                        return Err(p::Error("report command identity conflict".into()));
                    }
                    return Ok(true);
                }
            }
            Ok(false)
        };
        let heads = store.run_heads()?;
        if previous()? {
            return Ok(receipt);
        }
        let events = store
            .read_run(command.run.clone())
            .collect::<p::Result<Vec<_>>>()?;
        let summary = crate::run_summary_from_events(command.run.clone(), &events)?;
        if summary.status != p::RunStatus::Complete
            || !matches!(summary.source, p::Source::Schedule | p::Source::UserTurn)
            || summary.workspace.as_ref() != Some(&command.workspace)
            || summary.session != command.session
        {
            return Err(p::Error("invalid report source".into()));
        }
        let mut ends = events
            .iter()
            .filter(|e| e.kind == p::EventKind::RunComplete);
        let end = ends
            .next()
            .filter(|_| ends.next().is_none())
            .ok_or_else(|| p::Error("report completion is ambiguous".into()))?;
        let answer =
            crate::run_output::committed_answer(events.iter().map(|e| Ok(e.payload.clone())))?
                .ok_or_else(|| p::Error("missing committed report".into()))?;
        if p::sha256_content_digest(answer.as_bytes()) != command.answer_digest
            || !answer.contains(&command.excerpt)
        {
            return Err(p::Error("excerpt differs from the committed report".into()));
        }
        let scope = p::Scope(command.workspace.0.clone());
        let protection = store
            .content_protection()?
            .ok_or_else(|| p::Error("report excerpt protection unavailable".into()))?;
        let (_, body) = protection.seal_record(
            command.excerpt.as_bytes(),
            &scope,
            &format!("report-excerpt-body:{}", key.0),
            &p::canonical_digest(&("report-excerpt", &key))?,
        )?;
        let material = crate::production_artifact_store::material_receipt_record(
            &protection,
            &body,
            command.excerpt.as_bytes(),
        )?;
        let provenance = p::Provenance {
            source: p::Source::OwnerControl,
            actor: p::Actor::Owner,
            trust_tier: p::TrustTier::OwnerInput,
            caused_by: Some(end.event_id.clone()),
        };
        let at = now_ms();
        let make = |step: &str, payload| {
            p::Event::new(
                event_id(step),
                aggregate.clone(),
                None,
                payload,
                p::SchemaVersion(1),
                at,
                provenance.clone(),
            )
        };
        let mut batch = vec![
            make(
                "observation",
                p::EventPayload::ObservationRecorded(p::ObservationRecordedPayload {
                    source: p::Source::OwnerControl,
                    scope: scope.clone(),
                    grant_ref: None,
                    learning_reply: None,
                }),
            ),
            make(
                "memory",
                p::EventPayload::MemoryNodeAppended(p::MemoryNodeAppendedPayload {
                    node_id: p::NodeId(format!("report-memory:{}", key.0)),
                    kind: p::MemoryNodeType("reflection".into()),
                    content_ref: body.content_ref.clone(),
                    tier: p::StabilityTier::Working,
                    confidence: p::Confidence(0.4),
                    scope: scope.clone(),
                    resting_activation: p::RestingActivation(0.0),
                    recency: p::Recency(at),
                }),
            ),
        ];
        for (i, payload) in forme_cognition::owner_excerpt_candidate(
            candidate,
            scope,
            command.excerpt,
            p::EvidenceRef(event_id("observation").0),
            provenance.clone(),
        )?
        .into_iter()
        .enumerate()
        {
            batch.push(make(&format!("candidate-{i}"), payload));
        }
        let dependent = batch.iter().map(|event| event.event_id.clone()).collect();
        batch.push(make(
            "receipt",
            p::EventPayload::MemoryMaintenanceApplied(p::MemoryMaintenanceAppliedPayload {
                deltas_ref: p::MemoryDeltasRef(token.clone()),
            }),
        ));
        let expected = p::AggregateVersion {
            schema_version: p::SchemaVersion(1),
            value: heads.0.get(&aggregate).copied().unwrap_or(0),
            aggregate: aggregate.clone(),
        };
        if let Err(error) =
            store.append_owner_correction(vec![expected], batch, vec![body, material], dependent)
        {
            if !previous()? {
                return Err(error);
            }
        }
        services.memory.refresh_projection()?;
        services.cognition.refresh_projection()?;
        Ok(receipt)
    }
}
