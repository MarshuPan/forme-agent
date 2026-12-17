//! The messages of a tool exchange and owner input advance at a turn boundary.
use super::*;
impl RunCtx {
    pub fn continue_after_tool(&mut self, outcome: ResolvedOutcome) -> p::Result<()> {
        self.continue_after_tool_with_provenance(
            outcome,
            p::Provenance {
                source: p::Source::Internal,
                actor: p::Actor::System,
                trust_tier: p::TrustTier::VerifiedProcess,
                caused_by: None,
            },
        )
    }

    /// Records the native model proposal, also used to rehydrate a persisted
    /// approval wait. This appends no execution facts and grants no authority.
    pub fn record_model_tool_call(&mut self, call: &forme_models::ModelToolCall) -> p::Result<()> {
        if !self.pending_model_tool_call.is_empty() || call.call_id.0.trim().is_empty() {
            return Err(p::Error(
                "model tool exchange is already pending or incomplete".into(),
            ));
        }
        self.push_tool(call);
        Ok(())
    }

    pub(super) fn push_tool(&mut self, call: &forme_models::ModelToolCall) {
        self.messages.push(ModelMessage::tool_call(
            call,
            p::Provenance {
                source: p::Source::Internal,
                actor: p::Actor::Agent,
                trust_tier: p::TrustTier::Untrusted,
                caused_by: None,
            },
        ));
        self.pending_model_tool_call.push_back(call.call_id.clone());
    }

    pub fn continue_after_tool_with_provenance(
        &mut self,
        outcome: ResolvedOutcome,
        provenance: p::Provenance,
    ) -> p::Result<()> {
        let call_id = self
            .pending_model_tool_call
            .pop_front()
            .ok_or_else(|| p::Error("tool observation has no pending model call".into()))?;
        let content = match outcome {
            ResolvedOutcome::Completed(_, output) => output,
            ResolvedOutcome::Failed(_, detail) => format!("tool failure: {detail}"),
            ResolvedOutcome::Cancelled(reason) => format!("tool cancelled: {}", reason.0),
        };
        self.messages
            .push(ModelMessage::tool_result(call_id, content, provenance));
        if !self.pending_model_tool_call.is_empty() {
            return Ok(());
        }
        self.events
            .push(p::EventPayload::TurnComplete(p::TurnCompletePayload {
                turn_index: self.turn_index,
            }));

        self.turn_index = self.turn_index.saturating_add(1);
        self.effect = LoopEffect::None;
        self.state = LoopState::TurnComplete;
        Ok(())
    }

    pub fn adjust_next_decision(
        &mut self,
        text: String,
        provenance: p::Provenance,
    ) -> p::Result<()> {
        if self.state.is_terminal()
            || self.state.is_suspended()
            || text.trim().is_empty()
            || provenance.actor != p::Actor::Owner
            || provenance.trust_tier != p::TrustTier::OwnerInput
        {
            return Err(p::Error("cannot apply adjustment at this boundary".into()));
        }
        // Superseded tool proposals have not been dispatched. Do not send an
        // orphan assistant call or invent a result to fill its place.
        if matches!(self.effect, LoopEffect::Tool(_) | LoopEffect::ReadBatch(_)) {
            let keep = self
                .messages
                .len()
                .checked_sub(self.pending_model_tool_call.len())
                .ok_or_else(|| p::Error("invalid pending model calls".into()))?;
            self.messages.truncate(keep);
            self.pending_model_tool_call.clear();
        }
        if !matches!(self.effect, LoopEffect::None) {
            self.events
                .push(p::EventPayload::TurnComplete(p::TurnCompletePayload {
                    turn_index: self.turn_index,
                }));
            self.turn_index = self.turn_index.saturating_add(1);
        }
        self.messages.push(ModelMessage::input(text, provenance));
        self.effect = LoopEffect::None;
        self.state = LoopState::TurnComplete;
        Ok(())
    }
}
