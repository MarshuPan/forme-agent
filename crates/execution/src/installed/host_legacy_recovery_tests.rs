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
