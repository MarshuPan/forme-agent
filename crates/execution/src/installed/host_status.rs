#![forbid(unsafe_code)]

use forme_protocol as p;
use std::path::Path;

use super::{
    NativeServiceManager, ProductHostBroker, ISSUE_CORE_CONFIGURATION_PENDING,
    ISSUE_CORE_READINESS_BLOCKING, ISSUE_CORE_READINESS_STALE, ISSUE_CORE_READINESS_UNAVAILABLE,
    ISSUE_CORE_RECONCILIATION_UNAVAILABLE, ISSUE_CORE_SERVICE_STATE_UNKNOWN,
    ISSUE_CORE_SERVICE_STATUS_UNAVAILABLE, ISSUE_PRODUCT_LIFECYCLE_RECOVERY_REQUIRED,
    ISSUE_PRODUCT_SERVICE_STATUS_UNAVAILABLE,
};

impl<M: NativeServiceManager> ProductHostBroker<M> {
    pub(super) fn status_for(&self) -> p::Result<p::HostStatus> {
        let operations = self.journal.operations(0)?;
        let recovery = operations.iter().any(|operation| {
            operation.stage == p::MaintenanceStage::RecoveryRequired
                || operation.pending_stage.is_some()
        });
        let pending = operations
            .iter()
            .any(|operation| !operation.stage.is_terminal() || operation.pending_stage.is_some());
        let (native, service_status_unavailable) =
            match self.services.inspect(p::BuiltinServiceId::Brain) {
                Ok(status) => (status, false),
                Err(_) => (
                    p::NativeServiceStatus {
                        schema_version: p::SchemaVersion(1),
                        service: p::BuiltinServiceId::Brain,
                        state: p::NativeServiceState::Unknown,
                    },
                    true,
                ),
            };
        let configuration = self
            .product_config
            .as_ref()
            .map(|store| {
                let mut store = store
                    .lock()
                    .map_err(|_| p::Error("managed product configuration is unavailable".into()))?;
                store.snapshot()
            })
            .transpose()?;
        let acknowledged_data_identity = self
            .product_config
            .as_ref()
            .map(|store| {
                store
                    .lock()
                    .map_err(|_| p::Error("managed product configuration is unavailable".into()))?
                    .acknowledged_data_identity()
            })
            .transpose()?
            .flatten();
        let startup_reconciliation_failed = *self
            .startup_reconciliation_failed
            .lock()
            .map_err(|_| p::Error("host startup status is unavailable".into()))?;
        let configuration_ready = configuration.as_ref().is_some_and(|view| {
            view.configured
                && view.active_revision > 0
                && view.acknowledged_revision == Some(view.active_revision)
        });
        let (readiness_ready, readiness_issue) =
            match (self.brain_readiness_path.as_deref(), configuration.as_ref()) {
                (Some(path), Some(view)) if configuration_ready => read_brain_readiness(
                    path,
                    view.active_revision,
                    view.owner.as_ref(),
                    acknowledged_data_identity.as_ref(),
                ),
                (Some(_), Some(_)) => (false, None),
                (Some(_), None) => (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE)),
                (None, _) => (true, None),
            };
        let core_health = match native.state {
            p::NativeServiceState::Running if startup_reconciliation_failed => {
                p::CoreHealth::Degraded
            }
            p::NativeServiceState::Running if configuration_ready && readiness_ready => {
                p::CoreHealth::Ready
            }
            p::NativeServiceState::Running
                if readiness_issue == Some(ISSUE_CORE_READINESS_BLOCKING)
                    || readiness_issue == Some(ISSUE_CORE_READINESS_STALE) =>
            {
                p::CoreHealth::Degraded
            }
            p::NativeServiceState::Running => p::CoreHealth::Starting,
            p::NativeServiceState::Stopped => p::CoreHealth::Stopped,
            p::NativeServiceState::Starting => p::CoreHealth::Starting,
            p::NativeServiceState::Stopping => p::CoreHealth::Degraded,
            p::NativeServiceState::NotInstalled => p::CoreHealth::Unconfigured,
            p::NativeServiceState::Failed | p::NativeServiceState::Unknown => {
                p::CoreHealth::Unreachable
            }
        };
        let product_state = if recovery {
            p::ProductState::RecoveryRequired
        } else if pending {
            p::ProductState::Maintenance
        } else {
            match core_health {
                p::CoreHealth::Ready => p::ProductState::Ready,
                p::CoreHealth::Starting => p::ProductState::Starting,
                p::CoreHealth::Stopped => p::ProductState::Stopped,
                p::CoreHealth::Unconfigured => p::ProductState::ConfigurationRequired,
                _ => p::ProductState::Degraded,
            }
        };
        let mut allowed_operations = vec![
            "inspect".into(),
            "start_core".into(),
            "stop_core".into(),
            "restart_core".into(),
            "plan".into(),
            "execute".into(),
        ];
        let (network_change_available, network_status_unavailable) =
            match self.network_change_available() {
                Ok(available) => (available, false),
                Err(_) => (false, true),
            };
        if self.product_config.is_some() && network_change_available {
            allowed_operations.push("configure_lan".into());
        }
        if self.release_stager.is_some() {
            allowed_operations.extend(["stage_signed_release".into(), "uninstall_plan".into()]);
        }
        if self.release_stager.is_some()
            && (self.release_worker.is_some()
                || self.release_updater.as_ref().is_some_and(|u| u.available()))
        {
            allowed_operations.extend(["upgrade".into(), "rollback_compatible_release".into()]);
        }
        if self
            .restore_worker
            .as_ref()
            .is_some_and(|worker| worker.preflight().is_ok())
        {
            allowed_operations.push("commit_restore".into());
        }
        let mut issue_refs = Vec::new();
        if service_status_unavailable {
            issue_refs.push(ISSUE_CORE_SERVICE_STATUS_UNAVAILABLE.into());
        } else if native.state == p::NativeServiceState::Unknown {
            issue_refs.push(ISSUE_CORE_SERVICE_STATE_UNKNOWN.into());
        }
        if network_status_unavailable {
            issue_refs.push(ISSUE_PRODUCT_SERVICE_STATUS_UNAVAILABLE.into());
        }
        if recovery {
            issue_refs.push(ISSUE_PRODUCT_LIFECYCLE_RECOVERY_REQUIRED.into());
        }
        if configuration.as_ref().is_some_and(|view| {
            view.configured
                && view.active_revision > 0
                && view.acknowledged_revision != Some(view.active_revision)
        }) {
            issue_refs.push(ISSUE_CORE_CONFIGURATION_PENDING.into());
        }
        if startup_reconciliation_failed {
            issue_refs.push(ISSUE_CORE_RECONCILIATION_UNAVAILABLE.into());
        }
        if configuration_ready {
            if let Some(issue) = readiness_issue {
                issue_refs.push(issue.into());
            }
        }

        Ok(p::HostStatus {
            schema_version: p::SchemaVersion(1),
            install_id_safe_ref: self.install_id.clone(),
            product_state,
            core_health,
            active_release: self.active_release_id()?,
            active_config_revision: configuration
                .as_ref()
                .map_or(0, |view| view.active_revision),
            acknowledged_config_revision: configuration
                .as_ref()
                .and_then(|view| view.acknowledged_revision),
            issue_refs,
            allowed_operations,
        })
    }

    pub(super) fn mark_startup_reconciliation_failed(&self, failed: bool) {
        if let Ok(mut state) = self.startup_reconciliation_failed.lock() {
            *state = failed;
        }
    }
}

fn read_brain_readiness(
    path: &Path,
    active_revision: u64,
    owner: Option<&p::OwnerPrincipalRef>,
    data_identity: Option<&p::ProductDataAcknowledgement>,
) -> (bool, Option<&'static str>) {
    if crate::installed::reject_linked_ancestors(path).is_err() {
        return (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE));
    }
    let Ok(bytes) = std::fs::read(path) else {
        return (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE));
    };
    if bytes.len() > 64 * 1024 {
        return (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE));
    }
    let Ok(readiness) = serde_json::from_slice::<p::BrainReadiness>(&bytes) else {
        return (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE));
    };
    if readiness.validate().is_err() {
        return (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE));
    }
    let Some(owner) = owner else {
        return (false, Some(ISSUE_CORE_READINESS_STALE));
    };
    let owner_digest = p::sha256_content_digest(owner.0.as_bytes());
    let Some(data_identity) = data_identity else {
        return (false, Some(ISSUE_CORE_READINESS_STALE));
    };
    if readiness.config_revision != Some(active_revision)
        || readiness.owner_digest != owner_digest
        || readiness.owner_digest != data_identity.owner_digest
        || readiness.store_identity != data_identity.store_identity
        || readiness.composition_digest != data_identity.composition_digest
    {
        return (false, Some(ISSUE_CORE_READINESS_STALE));
    }
    match readiness.state {
        p::BrainReadinessState::Ready => (true, None),
        p::BrainReadinessState::Blocking => (false, Some(ISSUE_CORE_READINESS_BLOCKING)),
        p::BrainReadinessState::Unavailable => (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn readiness(owner: &p::OwnerPrincipalRef, state: p::BrainReadinessState) -> p::BrainReadiness {
        p::BrainReadiness {
            schema_version: p::SchemaVersion(1),
            state,
            owner_digest: p::sha256_content_digest(owner.0.as_bytes()),
            store_identity: p::SchemaDigest(format!("sha256:{}", "1".repeat(64))),
            composition_digest: p::SchemaDigest(format!("sha256:{}", "2".repeat(64))),
            doctor_digest: p::SchemaDigest(format!("sha256:{}", "3".repeat(64))),
            config_revision: Some(7),
            model_profiles: vec![p::ModelProfileRef("model:test".into())],
            provider: p::BrainReadinessComponent::Ready,
            worker: p::BrainReadinessComponent::Ready,
            notification: p::BrainReadinessComponent::Ready,
            issue_refs: Vec::new(),
        }
    }

    #[test]
    fn managed_readiness_requires_an_exact_owner_and_revision_fact() {
        let owner = p::OwnerPrincipalRef("owner:test".into());
        let path = std::env::temp_dir().join(format!(
            "forme-brain-readiness-{}-{}.json",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let value = readiness(&owner, p::BrainReadinessState::Ready);
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        let identity = p::ProductDataAcknowledgement {
            schema_version: p::SchemaVersion(1),
            owner_digest: value.owner_digest.clone(),
            store_identity: value.store_identity.clone(),
            execution_fence_digest: None,
            composition_digest: value.composition_digest.clone(),
        };
        assert_eq!(
            read_brain_readiness(&path, 7, Some(&owner), Some(&identity)),
            (true, None)
        );
        assert_eq!(
            read_brain_readiness(&path, 8, Some(&owner), Some(&identity)),
            (false, Some(ISSUE_CORE_READINESS_STALE))
        );
        assert_eq!(
            read_brain_readiness(
                &path,
                7,
                Some(&p::OwnerPrincipalRef("owner:other".into())),
                Some(&identity),
            ),
            (false, Some(ISSUE_CORE_READINESS_STALE))
        );
        let mut foreign = identity.clone();
        foreign.store_identity = p::sha256_content_digest(b"foreign-store");
        assert_eq!(
            read_brain_readiness(&path, 7, Some(&owner), Some(&foreign)),
            (false, Some(ISSUE_CORE_READINESS_STALE))
        );
        let mut foreign = identity.clone();
        foreign.composition_digest = p::sha256_content_digest(b"foreign-composition");
        assert_eq!(
            read_brain_readiness(&path, 7, Some(&owner), Some(&foreign)),
            (false, Some(ISSUE_CORE_READINESS_STALE))
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn managed_readiness_preserves_blocking_and_missing_states() {
        let owner = p::OwnerPrincipalRef("owner:test".into());
        let path = std::env::temp_dir().join(format!(
            "forme-brain-readiness-{}-{}.json",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let value = readiness(&owner, p::BrainReadinessState::Blocking);
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        assert_eq!(
            read_brain_readiness(
                &path,
                7,
                Some(&owner),
                Some(&p::ProductDataAcknowledgement {
                    schema_version: p::SchemaVersion(1),
                    owner_digest: value.owner_digest.clone(),
                    store_identity: value.store_identity.clone(),
                    execution_fence_digest: None,
                    composition_digest: value.composition_digest.clone(),
                })
            ),
            (false, Some(ISSUE_CORE_READINESS_BLOCKING))
        );
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            read_brain_readiness(&path, 7, Some(&owner), None),
            (false, Some(ISSUE_CORE_READINESS_UNAVAILABLE))
        );
    }
}
