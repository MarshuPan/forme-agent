//! Only approved independent local file reads may overlap. All decisions and
//! transcript mutations stay on the owning run thread.
use crate::*;

struct Work {
    intent: p::ActionIntent,
    plan: ExecutionPlan,
    sink: EventSink,
}
struct Outcome {
    intent: p::ActionIntent,
    sink: EventSink,
    execution: p::Result<ActionResult>,
}

impl ReactiveHarness {
    pub(super) fn execute_prepared_action(
        &self,
        run: &p::RunId,
        handle: &Arc<RunHandle>,
        record: &mut RunRecord,
        intent: p::ActionIntent,
        plan: ExecutionPlan,
        approval: Option<forme_approval::ApprovalGrant>,
    ) -> p::Result<()> {
        let work = self.begin_action(run, handle, record, intent, plan, approval)?;
        let result = self.invoke_work(work, handle);
        self.settle_action(run, handle, record, result)
    }

    pub(super) fn run_reads(
        &self,
        run: &p::RunId,
        handle: &Arc<RunHandle>,
        record: &mut RunRecord,
        calls: Vec<forme_models::ModelToolCall>,
    ) -> p::Result<()> {
        forme_models::validate_read_batch(&calls)?;
        if record
            .remaining_action_budget
            .is_some_and(|left| left < calls.len() as u64)
        {
            record.loop_ctx.terminate(
                p::RunStatus::Limited,
                StopReason::BudgetExhausted(forme_loop::BudgetKind::ToolCalls),
            );
            return self.finish_terminal(run, handle, record);
        }
        let mut batch = Vec::new();
        for call in calls {
            if !matches!(
                self.evaluate_tool(run, handle, record, call, Some(&mut batch))?,
                Flow::Continue
            ) {
                return Ok(());
            }
        }
        let mut resources = std::collections::BTreeSet::new();
        for (intent, plan) in &mut batch {
            if plan.backend != p::BackendKind::File
                || plan.affected_resources.is_empty()
                || plan
                    .affected_resources
                    .iter()
                    .any(|r| !resources.insert(r.0.clone()))
            {
                return Err(p::Error(
                    "file batch requires distinct local resources".into(),
                ));
            }
            let Some(checked) =
                self.prepare_action(run, handle, record, intent.clone(), plan.clone(), None)?
            else {
                return Ok(());
            };
            *plan = checked;
        }
        for pair in batch.chunks(2) {
            if handle.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let mut ready = Vec::new();
            for (intent, plan) in pair {
                let Some(plan) =
                    self.prepare_action(run, handle, record, intent.clone(), plan.clone(), None)?
                else {
                    return Ok(());
                };
                ready.push((intent.clone(), plan));
            }
            let mut jobs = Vec::new();
            for (intent, plan) in ready {
                jobs.push(self.begin_action(run, handle, record, intent, plan, None)?);
            }
            let results = std::thread::scope(|scope| {
                let workers: Vec<_> = jobs
                    .into_iter()
                    .map(|job| scope.spawn(move || self.invoke_work(job, handle)))
                    .collect();
                workers
                    .into_iter()
                    .map(|worker| {
                        worker
                            .join()
                            .map_err(|_| p::Error("file worker interrupted".into()))
                    })
                    .collect::<p::Result<Vec<_>>>()
            })?;
            for result in results {
                self.settle_action(run, handle, record, result)?;
                if record.loop_ctx.state.is_terminal() || record.loop_ctx.state.is_suspended() {
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn begin_action(
        &self,
        run: &p::RunId,
        handle: &Arc<RunHandle>,
        record: &mut RunRecord,
        intent: p::ActionIntent,
        plan: ExecutionPlan,
        approval: Option<forme_approval::ApprovalGrant>,
    ) -> p::Result<Work> {
        let turn = Some(current_turn(run, record.loop_ctx.turn_index));
        let provenance = internal_provenance(record.request.source);
        if let Some(grant) = approval.as_ref() {
            self.claim_approval_consumption(grant, &intent, &plan)?;
        }
        if let Some(remaining) = &mut record.remaining_action_budget {
            *remaining = remaining.saturating_sub(1);
        }
        record.loop_ctx.mark_action_planned();
        self.append(
            run.clone(),
            turn.clone(),
            provenance.clone(),
            p::EventPayload::ActionPlanned(p::ActionPlannedPayload {
                intent_id: intent.intent_id.clone(),
                plan_digest: plan.digest.clone(),
                backend: plan.backend,
                expected_effect: intent.expected_effect,
                source: intent.source,
                scope: intent.scope.clone(),
                approval_ref: plan.approval_ref.clone(),
                remote_placement: None,
            }),
        )?;
        record.loop_ctx.mark_action_running();
        let store = self.store.clone();
        let event_sequence = self.event_sequence.clone();
        let preview = handle.preview.clone();
        let event_run = run.clone();
        let event_turn = turn.clone();
        let event_provenance = provenance.clone();
        let external_action = is_external_action(&intent);
        let sink = EventSink::with_observer(move |payload| {
            let payload = if external_action {
                stamp_external_payload(payload.clone())
            } else {
                payload.clone()
            };
            let provenance = if external_action && is_external_observation(&payload) {
                untrusted_action_provenance()
            } else {
                event_provenance.clone()
            };
            append_event(
                &store,
                &event_sequence,
                event_run.clone(),
                event_turn.clone(),
                provenance,
                payload,
            )
            .map(|_| preview.notify(true))
        });

        Ok(Work { intent, plan, sink })
    }

    fn invoke_work(&self, work: Work, handle: &RunHandle) -> Outcome {
        let Work { intent, plan, sink } = work;
        let execution = self
            .backends
            .execute(plan, &sink, handle.cancel_token.clone());
        Outcome {
            execution,
            intent,
            sink,
        }
    }

    fn settle_action(
        &self,
        run: &p::RunId,
        handle: &Arc<RunHandle>,
        record: &mut RunRecord,
        result: Outcome,
    ) -> p::Result<()> {
        let Outcome {
            execution,
            intent,
            sink,
        } = result;
        let external_action = is_external_action(&intent);
        match execution {
            Ok(result) => self.after_action_result(
                run,
                handle,
                record,
                result,
                external_action,
                &intent.capability_ref,
            ),
            Err(error) => {
                // EventSink records only events accepted by the store observer.
                // A persisted Unknown takes precedence over errors and cancel:
                // neither permits another model turn or retries the real effect.
                if sink.events().iter().any(|event| {
                    matches!(event,
                        p::EventPayload::ActionOutcomeUnknown(p) if p.intent_id == intent.intent_id
                    )
                }) {
                    return self.suspend_unknown_action(run, handle, record, intent.intent_id);
                }
                self.append_failure(
                    run,
                    record,
                    p::FailureClass::ExecutionFailure,
                    &error.to_string(),
                )?;
                if handle.cancelled.load(Ordering::SeqCst) {
                    record
                        .loop_ctx
                        .terminate(p::RunStatus::Aborted, StopReason::UserCancel);
                    self.finish_terminal(run, handle, record)
                } else {
                    record.loop_ctx.continue_after_tool_with_provenance(
                        ResolvedOutcome::Failed(
                            p::FailureEvidenceRef(format!(
                                "execution-failure:{}",
                                intent.intent_id.0
                            )),
                            error.to_string(),
                        ),
                        action_observation_provenance(external_action),
                    )?;
                    self.persist_loop_events(run, record)
                }
            }
        }
    }
}
