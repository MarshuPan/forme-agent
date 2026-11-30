//! A live composition acknowledgement, separate from an OS Running observation.
use crate::{Error, ModelProfileRef, ReasonRef, Result, SchemaDigest, SchemaVersion};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProductDataAcknowledgement {
    pub schema_version: SchemaVersion,
    pub owner_digest: SchemaDigest,
    pub store_identity: SchemaDigest,
    pub execution_fence_digest: Option<SchemaDigest>,
    pub composition_digest: SchemaDigest,
}

/// The only product-level signal that may promote a running core to
/// `BrainReady`.  A gateway response is not sufficient on its own.  The
/// snapshot binds the live composition, doctor result, and configured model
/// profiles to the owner/store pair observed by the managed core.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrainReadinessState {
    Ready,
    Unavailable,
    Blocking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrainReadinessComponent {
    Ready,
    Disabled,
    Unavailable,
    Blocking,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BrainReadiness {
    pub schema_version: SchemaVersion,
    pub state: BrainReadinessState,
    pub owner_digest: SchemaDigest,
    pub store_identity: SchemaDigest,
    pub composition_digest: SchemaDigest,
    pub doctor_digest: SchemaDigest,
    pub config_revision: Option<u64>,
    pub model_profiles: Vec<ModelProfileRef>,
    pub provider: BrainReadinessComponent,
    pub worker: BrainReadinessComponent,
    pub notification: BrainReadinessComponent,
    pub issue_refs: Vec<ReasonRef>,
}

impl BrainReadiness {
    pub fn validate(&self) -> Result<()> {
        if self.schema_version != SchemaVersion(1)
            || self.model_profiles.is_empty()
            || self.config_revision.is_some_and(|revision| revision == 0)
            || self
                .issue_refs
                .iter()
                .any(|reason| reason.0.trim().is_empty())
        {
            return Err(Error("brain readiness is invalid".into()));
        }
        for digest in [
            &self.owner_digest,
            &self.store_identity,
            &self.composition_digest,
            &self.doctor_digest,
        ] {
            crate::sha256_digest_bytes(digest)?;
        }
        if self.state == BrainReadinessState::Ready
            && (self.config_revision.is_none()
                || self.provider != BrainReadinessComponent::Ready
                || self.worker == BrainReadinessComponent::Blocking
                || self.notification == BrainReadinessComponent::Blocking
                || !self.issue_refs.is_empty())
        {
            return Err(Error("ready brain readiness has blocking inputs".into()));
        }
        Ok(())
    }
}

impl ProductDataAcknowledgement {
    pub fn validate(&self) -> Result<()> {
        if self.schema_version != SchemaVersion(1) {
            return Err(Error("product data acknowledgement is invalid".into()));
        }
        for digest in [
            &self.owner_digest,
            &self.store_identity,
            &self.composition_digest,
        ]
        .into_iter()
        .chain(self.execution_fence_digest.iter())
        {
            crate::sha256_digest_bytes(digest)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready() -> BrainReadiness {
        BrainReadiness {
            schema_version: SchemaVersion(1),
            state: BrainReadinessState::Ready,
            owner_digest: SchemaDigest(format!("sha256:{}", "0".repeat(64))),
            store_identity: SchemaDigest(format!("sha256:{}", "1".repeat(64))),
            composition_digest: SchemaDigest(format!("sha256:{}", "2".repeat(64))),
            doctor_digest: SchemaDigest(format!("sha256:{}", "3".repeat(64))),
            config_revision: Some(1),
            model_profiles: vec![ModelProfileRef("provider:model".into())],
            provider: BrainReadinessComponent::Ready,
            worker: BrainReadinessComponent::Ready,
            notification: BrainReadinessComponent::Ready,
            issue_refs: Vec::new(),
        }
    }

    #[test]
    fn ready_requires_acknowledged_configuration_and_provider() {
        let mut value = ready();
        value.config_revision = None;
        assert!(value.validate().is_err());
        let mut value = ready();
        value.provider = BrainReadinessComponent::Unavailable;
        assert!(value.validate().is_err());
    }

    #[test]
    fn unavailable_readiness_can_explain_missing_configuration() {
        let mut value = ready();
        value.state = BrainReadinessState::Unavailable;
        value.config_revision = None;
        value.provider = BrainReadinessComponent::Unavailable;
        value.issue_refs = vec![ReasonRef("product-configuration-unacknowledged".into())];
        assert!(value.validate().is_ok());
    }
}
