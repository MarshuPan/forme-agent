//! Host-owned historical evidence collection for legacy release recovery.
//!
//! The collector is deliberately injected as a fixed Host capability.  Web
//! requests can name an evidence digest, but they cannot supply the evidence
//! body or any of the source paths used to produce it.
use super::{HostAuth, NativeServiceManager, ProductConfigStore, ProductHostBroker};
use crate::installed::IsolatedExecutorHost;
use forme_protocol as p;
use std::time::{Duration, Instant};

#[derive(Clone)]
struct LegacyEvidenceObservation {
    revision: u64,
    head: p::SchemaDigest,
    history_digest: p::SchemaDigest,
    reviewed_at: p::Timestamp,
}

impl LegacyEvidenceObservation {
    fn from_evidence(evidence: &p::LegacyReleaseRecoveryEvidence) -> Self {
        Self {
            revision: evidence.current_journal_sequence,
            head: evidence.current_journal_head.clone(),
            history_digest: evidence.current_journal_history_digest.clone(),
            reviewed_at: evidence.reviewed_at,
        }
    }
}

pub struct LegacyRecoveryEvidenceContext {
    pub installation_id: String,
    pub owner: p::OwnerPrincipalRef,
    pub operation: p::MaintenanceOperation,
    pub takeover: p::ProductReleaseTakeover,
    pub current_revision: u64,
    pub current_journal_head: p::SchemaDigest,
    pub current_history_digest: p::SchemaDigest,
    pub worker_digest: p::SchemaDigest,
    pub config_revision: u64,
    pub config_digest: p::SchemaDigest,
    pub active_release_digest: p::SchemaDigest,
    pub reviewed_at: p::Timestamp,
}

/// A fixed, Host-only source of historical installation evidence.  An
/// implementation must read only protected installation inputs and return
/// `Unverifiable` when the historical chain cannot be established.
pub trait LegacyRecoveryEvidenceCollector: Send + Sync {
    fn collect(
        &self,
        context: LegacyRecoveryEvidenceContext,
    ) -> p::Result<p::LegacyReleaseRecoveryEvidence>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct UnavailableLegacyRecoveryEvidence;

impl LegacyRecoveryEvidenceCollector for UnavailableLegacyRecoveryEvidence {
    fn collect(
        &self,
        _context: LegacyRecoveryEvidenceContext,
    ) -> p::Result<p::LegacyReleaseRecoveryEvidence> {
        Err(p::Error(
            "legacy recovery evidence collector is unavailable".into(),
        ))
    }
}

impl<M: NativeServiceManager> ProductHostBroker<M> {
    pub fn owner_legacy_recovery_evidence(
        &self,
        auth: &HostAuth,
        operation_id: &str,
        workers: &dyn IsolatedExecutorHost,
        now: p::Timestamp,
    ) -> p::Result<p::LegacyReleaseRecoveryEvidence> {
        self.verify_web_configuration_auth(auth)?;
        p::validate_product_id(operation_id)?;
        let mut config = self
            .product_config
            .as_ref()
            .ok_or_else(invalid)?
            .lock()
            .map_err(|_| invalid())?;
        let owner = config.maintenance_owner()?.ok_or_else(invalid)?;
        let mut evidence = None;
        workers.with_quiescent_workers(&mut |worker_digest| {
            let (revision, head, history_digest) = self.journal.checkpoint()?;
            evidence = Some(self.collect_legacy_evidence(
                operation_id,
                owner.clone(),
                &mut config,
                worker_digest,
                LegacyEvidenceObservation {
                    revision,
                    head,
                    history_digest,
                    reviewed_at: now,
                },
            )?);
            Ok(())
        })?;
        evidence.ok_or_else(invalid)
    }

    pub fn owner_legacy_recovery_reviews(
        &self,
        auth: &HostAuth,
    ) -> p::Result<p::LegacyReleaseRecoveryReviewList> {
        self.verify_web_configuration_auth(auth)?;
        let mut config = self
            .product_config
            .as_ref()
            .ok_or_else(invalid)?
            .lock()
            .map_err(|_| invalid())?;
        let owner = config.maintenance_owner()?.ok_or_else(invalid)?;
        self.journal.legacy_recovery_reviews(&owner)
    }

    pub fn owner_legacy_recovery_review_operation(
        &self,
        auth: &HostAuth,
        id: &str,
    ) -> p::Result<p::LegacyReleaseRecoveryReviewView> {
        self.verify_web_configuration_auth(auth)?;
        p::validate_product_id(id)?;
        let mut config = self
            .product_config
            .as_ref()
            .ok_or_else(invalid)?
            .lock()
            .map_err(|_| invalid())?;
        let owner = config.maintenance_owner()?.ok_or_else(invalid)?;
        let view = self.journal.legacy_recovery_review_operation(id)?;
        if view.request.owner != owner {
            return Err(invalid());
        }
        Ok(view)
    }

    pub fn owner_legacy_recovery(
        &self,
        auth: &HostAuth,
        apply: p::LegacyReleaseRecoveryApply,
        workers: &dyn IsolatedExecutorHost,
        now: p::Timestamp,
    ) -> p::Result<p::LegacyReleaseRecoveryReviewView> {
        self.verify_web_configuration_auth(auth)?;
        apply.validate()?;
        let mut config = self
            .product_config
            .as_ref()
            .ok_or_else(invalid)?
            .lock()
            .map_err(|_| invalid())?;
        let owner = config.maintenance_owner()?.ok_or_else(invalid)?;
        if owner != apply.owner {
            return Err(invalid());
        }
        if let Ok(view) = self
            .journal
            .legacy_recovery_review_operation(&apply.review_id)
        {
            if legacy_apply_replay_matches(&view, &apply, &owner)? {
                return Ok(view);
            }
            return Err(invalid());
        }
        let deadline = recovery_deadline(now, apply.requested_deadline)?;
        if self.journal.revision()? != apply.expected_revision {
            return Err(invalid());
        }
        let mut result = None;
        workers.with_quiescent_workers(&mut |worker_digest| {
            let evidence = self.cached_legacy_evidence(&apply.evidence_digest)?;
            if evidence.owner != owner
                || evidence.original_operation_id != apply.original_operation_id
                || evidence.current_journal_sequence != apply.expected_revision
            {
                return Err(invalid());
            }
            let observation = LegacyEvidenceObservation::from_evidence(&evidence);
            let checkpoint = self.journal.checkpoint()?;
            if checkpoint.0 != observation.revision
                || checkpoint.1 != observation.head
                || checkpoint.2 != observation.history_digest
            {
                return Err(invalid());
            }
            let evidence = self.collect_legacy_evidence(
                &apply.original_operation_id,
                owner.clone(),
                &mut config,
                worker_digest,
                observation,
            )?;
            if evidence.digest()? != apply.evidence_digest
                || evidence.status != p::LegacyReleaseRecoveryEvidenceStatus::Verified
            {
                return Err(invalid());
            }
            let request = p::LegacyReleaseRecoveryReviewRequest {
                schema_version: p::SchemaVersion(1),
                review_id: apply.review_id.clone(),
                idempotency_key: apply.idempotency_key.clone(),
                expected_revision: apply.expected_revision,
                owner: owner.clone(),
                evidence,
                evidence_digest: apply.evidence_digest.clone(),
                requested_deadline: apply.requested_deadline,
            };
            if let Some(view) = self.journal.find_legacy_recovery_review(&request)? {
                result = Some(view);
                return Ok(());
            }
            self.journal
                .begin_legacy_recovery_review(request.clone(), actual_now()?)?;
            let request_digest = request.digest()?;
            let verification = p::LegacyReleaseRecoveryReviewVerification {
                schema_version: p::SchemaVersion(1),
                review_id: request.review_id.clone(),
                request_digest,
                expected_revision: self.journal.revision()?,
                owner: owner.clone(),
                requested_deadline: apply.requested_deadline,
            };
            self.journal.commit_legacy_recovery_review(
                verification,
                apply.evidence_digest.clone(),
                actual_now()?,
            )?;
            let _ = deadline;
            Ok(())
        })?;
        result
            .or_else(|| {
                self.journal
                    .legacy_recovery_review_operation(&apply.review_id)
                    .ok()
            })
            .ok_or_else(invalid)
    }

    pub fn verify_owner_legacy_recovery(
        &self,
        auth: &HostAuth,
        verification: p::LegacyReleaseRecoveryReviewVerification,
        workers: &dyn IsolatedExecutorHost,
        now: p::Timestamp,
    ) -> p::Result<p::LegacyReleaseRecoveryReviewView> {
        self.verify_web_configuration_auth(auth)?;
        verification.validate()?;
        let mut config = self
            .product_config
            .as_ref()
            .ok_or_else(invalid)?
            .lock()
            .map_err(|_| invalid())?;
        let owner = config.maintenance_owner()?.ok_or_else(invalid)?;
        let view = self
            .journal
            .legacy_recovery_review_operation(&verification.review_id)?;
        if verification.owner != owner
            || view.request.owner != owner
            || view.request_digest != verification.request_digest
        {
            return Err(invalid());
        }
        if view.stage == p::LegacyReleaseRecoveryReviewStage::Committed {
            if !legacy_verification_replay_matches(&view, &verification, &owner)? {
                return Err(invalid());
            }
            return Ok(view);
        }
        let deadline = recovery_deadline(now, verification.requested_deadline)?;
        let intent_revision = view
            .request
            .expected_revision
            .checked_add(1)
            .ok_or_else(invalid)?;
        if view.revision != intent_revision
            || verification.expected_revision != intent_revision
            || self.journal.revision()? != verification.expected_revision
        {
            return Err(invalid());
        }
        workers.with_quiescent_workers(&mut |worker_digest| {
            let observation = LegacyEvidenceObservation::from_evidence(&view.request.evidence);
            let evidence = self.collect_legacy_evidence(
                &view.request.evidence.original_operation_id,
                owner.clone(),
                &mut config,
                worker_digest,
                observation,
            )?;
            if evidence.digest()? != view.request.evidence_digest
                || evidence.status != p::LegacyReleaseRecoveryEvidenceStatus::Verified
            {
                return Err(invalid());
            }
            self.journal.commit_legacy_recovery_review(
                verification.clone(),
                view.request.evidence_digest.clone(),
                actual_now()?,
            )?;
            let _ = deadline;
            Ok(())
        })?;
        self.journal
            .legacy_recovery_review_operation(&verification.review_id)
    }

    fn collect_legacy_evidence(
        &self,
        operation_id: &str,
        owner: p::OwnerPrincipalRef,
        config: &mut ProductConfigStore,
        worker_digest: p::SchemaDigest,
        observation: LegacyEvidenceObservation,
    ) -> p::Result<p::LegacyReleaseRecoveryEvidence> {
        let collector = self
            .legacy_recovery_collector
            .as_ref()
            .ok_or_else(invalid)?;
        let operation = self.journal.operation(operation_id)?;
        let takeover = self
            .journal
            .release_takeover(operation_id)?
            .ok_or_else(invalid)?;
        let operation_command_digest = operation.command_digest.clone();
        let operation_release_ref = operation.original_release_ref.clone();
        let takeover_release_digest = takeover.release.original_release_digest.clone();
        let (config_owner, config_revision, config_digest) =
            config.release_configuration_identity()?;
        if config_owner != owner {
            return Err(invalid());
        }
        let active = self.active_release_state()?;
        let active_release_digest = active.digest.ok_or_else(invalid)?;
        let current_revision = observation.revision;
        let current_journal_head = observation.head.clone();
        let current_history_digest = observation.history_digest.clone();
        let evidence = collector.collect(LegacyRecoveryEvidenceContext {
            installation_id: self.install_id.clone(),
            owner: owner.clone(),
            operation,
            takeover,
            current_revision,
            current_journal_head: current_journal_head.clone(),
            current_history_digest: current_history_digest.clone(),
            worker_digest: worker_digest.clone(),
            config_revision,
            config_digest: config_digest.clone(),
            active_release_digest: active_release_digest.clone(),
            reviewed_at: observation.reviewed_at,
        })?;
        evidence.validate()?;
        if evidence.installation_id != self.install_id
            || evidence.owner != owner
            || evidence.original_operation_id != operation_id
            || evidence.current_journal_sequence != current_revision
            || evidence.current_journal_head != current_journal_head
            || evidence.current_journal_history_digest != current_history_digest
            || evidence.current_worker_digest != worker_digest
            || evidence.current_config_digest != config_digest
            || evidence.current_program_digest != active_release_digest
            || evidence.original_command_digest != operation_command_digest
            || evidence.original_release_ref != operation_release_ref
            || evidence.original_release_digest != takeover_release_digest
            || evidence.reviewed_at != observation.reviewed_at
        {
            return Err(invalid());
        }
        let digest = evidence.digest()?;
        let mut cache = self
            .legacy_recovery_evidence
            .lock()
            .map_err(|_| invalid())?;
        if !cache.contains_key(&digest.0) {
            while cache.len() >= 32 {
                let Some(key) = cache.keys().next().cloned() else {
                    break;
                };
                cache.remove(&key);
            }
        }
        cache.insert(digest.0, evidence.clone());
        Ok(evidence)
    }

    fn cached_legacy_evidence(
        &self,
        digest: &p::SchemaDigest,
    ) -> p::Result<p::LegacyReleaseRecoveryEvidence> {
        p::validate_product_digest(digest)?;
        self.legacy_recovery_evidence
            .lock()
            .map_err(|_| invalid())?
            .get(&digest.0)
            .cloned()
            .ok_or_else(invalid)
    }
}

fn legacy_apply_replay_matches(
    view: &p::LegacyReleaseRecoveryReviewView,
    apply: &p::LegacyReleaseRecoveryApply,
    owner: &p::OwnerPrincipalRef,
) -> p::Result<bool> {
    view.validate()?;
    apply.validate()?;
    Ok(view.request_digest == view.request.digest()?
        && view.request.owner == *owner
        && view.request.review_id == apply.review_id
        && view.request.evidence.original_operation_id == apply.original_operation_id
        && view.request.idempotency_key == apply.idempotency_key
        && view.request.expected_revision == apply.expected_revision
        && view.request.requested_deadline == apply.requested_deadline
        && view.request.evidence_digest == apply.evidence_digest)
}

fn legacy_verification_replay_matches(
    view: &p::LegacyReleaseRecoveryReviewView,
    verification: &p::LegacyReleaseRecoveryReviewVerification,
    owner: &p::OwnerPrincipalRef,
) -> p::Result<bool> {
    view.validate()?;
    verification.validate()?;
    let intent_revision = view
        .request
        .expected_revision
        .checked_add(1)
        .ok_or_else(invalid)?;
    Ok(view.stage == p::LegacyReleaseRecoveryReviewStage::Committed
        && view.request_digest == view.request.digest()?
        && view.request.review_id == verification.review_id
        && view.request.owner == *owner
        && verification.owner == *owner
        && verification.request_digest == view.request_digest
        && verification.expected_revision == intent_revision)
}

fn recovery_deadline(now: p::Timestamp, deadline: p::Timestamp) -> p::Result<Instant> {
    if now < 0 || deadline <= now || deadline.saturating_sub(now) > 120_000 {
        return Err(invalid());
    }
    Ok(Instant::now() + Duration::from_millis((deadline - now) as u64))
}

fn actual_now() -> p::Result<p::Timestamp> {
    super::host_configuration::current_timestamp()
}

fn invalid() -> p::Error {
    p::Error(
        "legacy recovery evidence is unavailable, stale or unverifiable; inspect the original operation"
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn digest(value: &str) -> p::SchemaDigest {
        p::canonical_digest(&value).unwrap()
    }

    fn review_request() -> p::LegacyReleaseRecoveryReviewRequest {
        let owner = p::OwnerPrincipalRef("owner:legacy-test".into());
        let owner_digest = p::sha256_content_digest(owner.0.as_bytes());
        let data_identity = p::ProductReleaseDataIdentity {
            schema_version: p::SchemaVersion(1),
            config_schema_version: 1,
            database_schema_version: 1,
            owner_digest: owner_digest.clone(),
            store_identity: digest("store"),
            schema_digest: digest("schema"),
            database_digest: digest("database"),
            event_count: 1,
            last_stream_seq: 1,
        };
        let evidence = p::LegacyReleaseRecoveryEvidence {
            schema_version: p::SchemaVersion(1),
            status: p::LegacyReleaseRecoveryEvidenceStatus::Verified,
            installation_id: "install:legacy-test".into(),
            owner: owner.clone(),
            original_operation_id: "upgrade:legacy".into(),
            original_command_digest: digest("command"),
            original_release_ref: "release-old".into(),
            original_release_digest: digest("release"),
            historical_journal_head: digest("head"),
            historical_journal_sequence: 7,
            historical_journal_history_digest: digest("history"),
            historical_archive_digest: digest("archive"),
            current_journal_head: digest("head"),
            current_journal_sequence: 7,
            current_journal_history_digest: digest("history"),
            current_observation_digest: digest("observation"),
            historical_data_identity: data_identity.clone(),
            current_data_identity: data_identity,
            historical_worker_digest: digest("worker"),
            current_worker_digest: digest("worker"),
            historical_service_digest: digest("service"),
            current_service_digest: digest("service"),
            historical_config_digest: digest("config"),
            current_config_digest: digest("config"),
            historical_program_digest: digest("program"),
            current_program_digest: digest("program"),
            repair_package_digest: digest("repair"),
            reader_updater_compatibility_digest: digest("compatibility"),
            reviewed_at: 10,
            reason_digest: None,
        };
        let mut request = p::LegacyReleaseRecoveryReviewRequest {
            schema_version: p::SchemaVersion(1),
            review_id: "review:legacy".into(),
            idempotency_key: "key:legacy".into(),
            expected_revision: 7,
            owner,
            evidence_digest: digest("placeholder"),
            evidence,
            requested_deadline: 20_000,
        };
        request.evidence_digest = request.evidence.digest().unwrap();
        request
    }

    fn context() -> LegacyRecoveryEvidenceContext {
        let owner = p::OwnerPrincipalRef("owner:legacy-test".into());
        let command_digest = digest("command");
        let original_release_digest = digest("release");
        let takeover = p::ProductReleaseTakeover {
            schema_version: p::SchemaVersion(1),
            release: p::ProductReleaseRequest {
                schema_version: p::SchemaVersion(1),
                install_ref: "install:legacy-test".into(),
                operation_id: "upgrade:legacy-test".into(),
                command_digest: command_digest.clone(),
                change: p::ProductReleaseChange::Upgrade,
                original_release_ref: "release:old".into(),
                original_release_digest: original_release_digest.clone(),
                target_release_ref: "release:new".into(),
                target_release_digest: digest("target"),
                backup_ref: "backup:legacy".into(),
            },
            installation_digest: digest("installation"),
            owner: owner.clone(),
            expected_config_revision: 1,
            expected_config_digest: digest("config"),
            deadline: 20_000,
            readiness_nonce: "a".repeat(64),
        };
        LegacyRecoveryEvidenceContext {
            installation_id: "install:legacy-test".into(),
            owner,
            operation: p::MaintenanceOperation {
                schema_version: p::SchemaVersion(1),
                operation_id: "upgrade:legacy-test".into(),
                command_digest,
                revision: 1,
                stage: p::MaintenanceStage::Validated,
                pending_stage: Some(p::MaintenanceStage::Quiescing),
                original_release_ref: "release:old".into(),
                target_release_ref: "release:new".into(),
                data_candidate_ref: None,
                backup_ref: Some("backup:legacy".into()),
                receipts: Vec::new(),
                failure_ref: None,
                network_result: None,
            },
            takeover,
            current_revision: 1,
            current_journal_head: digest("head"),
            current_history_digest: digest("history"),
            worker_digest: digest("worker"),
            config_revision: 1,
            config_digest: digest("config"),
            active_release_digest: original_release_digest,
            reviewed_at: 10_001,
        }
    }

    #[test]
    fn unavailable_collector_fails_closed_without_evidence() {
        let result = UnavailableLegacyRecoveryEvidence.collect(context());
        assert!(result.is_err());
    }

    #[test]
    fn legacy_apply_replay_requires_the_complete_original_binding() {
        let request = review_request();
        let view = p::LegacyReleaseRecoveryReviewView {
            schema_version: p::SchemaVersion(1),
            request: request.clone(),
            request_digest: request.digest().unwrap(),
            revision: 8,
            stage: p::LegacyReleaseRecoveryReviewStage::Intent,
            receipt_digest: None,
        };
        let apply = p::LegacyReleaseRecoveryApply {
            schema_version: p::SchemaVersion(1),
            review_id: request.review_id.clone(),
            original_operation_id: request.evidence.original_operation_id.clone(),
            idempotency_key: request.idempotency_key.clone(),
            expected_revision: request.expected_revision,
            owner: request.owner.clone(),
            evidence_digest: request.evidence_digest.clone(),
            requested_deadline: request.requested_deadline,
        };
        assert!(legacy_apply_replay_matches(&view, &apply, &request.owner).unwrap());
        for changed in [
            {
                let mut value = apply.clone();
                value.original_operation_id = "upgrade:other".into();
                value
            },
            {
                let mut value = apply.clone();
                value.expected_revision += 1;
                value
            },
            {
                let mut value = apply.clone();
                value.requested_deadline += 1;
                value
            },
            {
                let mut value = apply.clone();
                value.evidence_digest = digest("other-evidence");
                value
            },
        ] {
            assert!(!legacy_apply_replay_matches(&view, &changed, &request.owner).unwrap());
        }
    }

    #[test]
    fn legacy_verification_replay_requires_the_complete_original_binding() {
        let request = review_request();
        let view = p::LegacyReleaseRecoveryReviewView {
            schema_version: p::SchemaVersion(1),
            request: request.clone(),
            request_digest: request.digest().unwrap(),
            revision: 9,
            stage: p::LegacyReleaseRecoveryReviewStage::Committed,
            receipt_digest: Some(digest("receipt")),
        };
        let verification = p::LegacyReleaseRecoveryReviewVerification {
            schema_version: p::SchemaVersion(1),
            review_id: request.review_id.clone(),
            request_digest: view.request_digest.clone(),
            expected_revision: request.expected_revision + 1,
            owner: request.owner.clone(),
            requested_deadline: request.requested_deadline + 1,
        };
        verification.validate().unwrap();
        assert!(legacy_verification_replay_matches(&view, &verification, &request.owner).unwrap());
        for changed in [
            {
                let mut value = verification.clone();
                value.review_id = "review:other".into();
                value
            },
            {
                let mut value = verification.clone();
                value.request_digest = digest("other-request");
                value
            },
            {
                let mut value = verification.clone();
                value.expected_revision += 1;
                value
            },
            {
                let mut value = verification.clone();
                value.owner = p::OwnerPrincipalRef("owner:other".into());
                value
            },
        ] {
            assert!(!legacy_verification_replay_matches(&view, &changed, &request.owner).unwrap());
        }
    }
}
