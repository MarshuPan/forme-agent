//! The run record is locked during model I/O. An independent, bounded inbox
//! lets an authenticated owner supersede an unexecuted decision.
use crate::*;

#[derive(Default)]
pub(super) struct Inbox {
    open: bool,
    command: Option<p::TurnAdjustment>,
}

pub(super) struct Window<'a>(&'a RunHandle);
impl<'a> Window<'a> {
    pub(super) fn open(handle: &'a RunHandle, public: bool) -> p::Result<Self> {
        handle.adjustments.lock().map_err(|_| invalid())?.open = public;
        Ok(Self(handle))
    }
    pub(super) fn apply(
        self,
        harness: &ReactiveHarness,
        record: &mut RunRecord,
    ) -> p::Result<bool> {
        let mut inbox = self.0.adjustments.lock().map_err(|_| invalid())?;
        inbox.open = false;
        let Some(change) = inbox.command.take() else {
            return Ok(false);
        };
        if self.0.cancelled.load(Ordering::SeqCst)
            || record.loop_ctx.state.is_suspended()
            || record.loop_ctx.state.is_terminal()
        {
            return Ok(false);
        }
        let provenance = request_provenance(&record.request);
        record
            .loop_ctx
            .adjust_next_decision(change.text.clone(), provenance)?;
        harness.adjustment_receipt(&change, "applied")?;
        self.0.preview.notify(true);
        Ok(true)
    }
}
impl Drop for Window<'_> {
    fn drop(&mut self) {
        if let Ok(mut inbox) = self.0.adjustments.lock() {
            inbox.open = false;
            inbox.command = None;
        }
    }
}
fn invalid() -> p::Error {
    p::Error("turn adjustment cannot be applied".into())
}

impl ReactiveHarness {
    pub fn adjust_turn(&self, change: p::TurnAdjustment) -> p::Result<String> {
        change.validate()?;
        let _guard = self.data_read_guard()?;
        let handle = self.run_handle(&change.run)?;
        let mut inbox = handle.adjustments.lock().map_err(|_| invalid())?;
        let events = self
            .store
            .read_run(change.run.clone())
            .collect::<p::Result<Vec<_>>>()?;
        let summary = run_summary_from_events(change.run.clone(), &events)?;
        if summary.session != change.session
            || summary.source != p::Source::UserTurn
            || summary.last_stream_seq < change.after
        {
            return Err(invalid());
        }
        let digest = p::canonical_digest(&change)?.0;
        for event in events.iter().rev() {
            if let p::EventPayload::CommunicationEventReceived(value) = &event.payload {
                if value.channel_adapter.0 == "forme:turn-input"
                    && value.participant.0 == change.command
                    && event.provenance.actor == p::Actor::Owner
                {
                    if value.content_ref.as_ref().map(|v| &v.0) != Some(&digest) {
                        return Err(invalid());
                    }
                    return Ok(if value.carrier.0 == "applied" {
                        "applied"
                    } else if inbox
                        .command
                        .as_ref()
                        .is_some_and(|v| v.command == change.command)
                    {
                        "accepted"
                    } else {
                        "expired"
                    }
                    .into());
                }
            }
        }
        if !inbox.open
            || inbox.command.is_some()
            || handle.cancelled.load(Ordering::SeqCst)
            || !matches!(
                summary.status,
                p::RunStatus::Running | p::RunStatus::Accepted
            )
            || events.iter().any(|e| {
                e.stream_seq > change.after
                    && matches!(
                        e.kind,
                        p::EventKind::ActionPlanned
                            | p::EventKind::RunWaiting
                            | p::EventKind::TurnComplete
                    )
            })
        {
            return Err(invalid());
        }
        self.adjustment_receipt(&change, "accepted")?;
        inbox.command = Some(change);
        drop(inbox);
        handle.preview.notify(true);
        Ok("accepted".into())
    }

    pub(super) fn adjustment_receipt(
        &self,
        change: &p::TurnAdjustment,
        status: &str,
    ) -> p::Result<()> {
        self.append(
            change.run.clone(),
            None,
            p::Provenance {
                source: p::Source::UserTurn,
                actor: p::Actor::Owner,
                trust_tier: p::TrustTier::OwnerInput,
                caused_by: None,
            },
            p::EventPayload::CommunicationEventReceived(p::CommunicationEventReceivedPayload {
                modality: p::Modality::Text,
                carrier: p::CarrierRef(status.into()),
                channel_adapter: p::ChannelAdapterRef("forme:turn-input".into()),
                participant: p::ParticipantId(change.command.clone()),
                scope: p::Scope(change.session.0.clone()),
                session_ref: None,
                content_ref: Some(p::ContentRef(p::canonical_digest(change)?.0)),
            }),
        )?;
        Ok(())
    }
}
