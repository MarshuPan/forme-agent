//! Durable publication, recovery, and validation for product configuration.
use super::journal::{Intent, SnapshotRef};
use super::*;

impl ProductConfigStore {
    pub(super) fn commit_state(
        &mut self,
        operation: String,
        digest: p::SchemaDigest,
        state: ConfigState,
    ) -> p::Result<()> {
        let network = self.active_network()?;
        self.commit_state_with_network(operation, digest, state, network)
    }

    pub(super) fn commit_state_with_network(
        &mut self,
        operation: String,
        digest: p::SchemaDigest,
        state: ConfigState,
        network: p::ProductNetworkConfig,
    ) -> p::Result<()> {
        state.validate(&self.template)?;
        let reference = materialize::stage_with_network(&self.template, &state, &network)?;
        self.journal.prepare(Intent {
            operation,
            digest,
            snapshot: reference,
        })?;
        self.recover()
    }

    pub(super) fn recover(&mut self) -> p::Result<()> {
        let Some(intent) = self.journal.pending().cloned() else {
            return Ok(());
        };
        let state = self.load_state(&intent.snapshot)?;
        managed::verify_keys(&state)?;
        if self.state.owner.is_some() && state.owner != self.state.owner {
            return Err(invalid());
        }
        if intent.snapshot.core_digest.is_some() {
            let bytes = materialize::core_bytes(&self.template, &intent.snapshot)?;
            let actual: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            if actual != materialize::core_config(&self.template, &state)? {
                return Err(invalid());
            }
            for path in state.credentials.values() {
                storage::secret(path)?;
            }
            storage::publish(&self.template.core_config_path, &bytes)?;
        }
        if intent.snapshot.web_network_digest.is_some() {
            let bytes = materialize::web_network_bytes(&self.template, &intent.snapshot)?;
            let path = self
                .template
                .web_network_config_path
                .as_ref()
                .ok_or_else(invalid)?;
            storage::publish(path, &bytes)?;
        }
        self.journal.commit(intent.operation)?;
        self.state = state;
        Ok(())
    }

    pub(super) fn load_state(&self, reference: &SnapshotRef) -> p::Result<ConfigState> {
        let bytes = storage::read(
            &materialize::revision_directory(&self.template, &reference.id).join("state.json"),
            MAX_STATE_BYTES,
        )?;
        if materialize::bytes_digest(&bytes) != reference.state_digest {
            return Err(invalid());
        }
        let state: ConfigState = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        state.validate(&self.template)?;
        self.verify_installed_file(&state)?;
        if state.revision != reference.revision {
            return Err(invalid());
        }
        Ok(state)
    }

    pub(super) fn verify_published(&self) -> p::Result<()> {
        self.state.validate(&self.template)?;
        self.verify_installed_file(&self.state)?;
        managed::verify_keys(&self.state)?;
        if let Some(reference) = self
            .journal
            .current()
            .filter(|value| value.core_digest.is_some())
        {
            let bytes = storage::read(&self.template.core_config_path, MAX_CONFIG_BYTES)?;
            if Some(materialize::bytes_digest(&bytes)) != reference.core_digest {
                return Err(invalid());
            }
            let expected = materialize::core_config(&self.template, &self.state)?;
            let actual: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            if actual != expected {
                return Err(invalid());
            }
        } else if self.template.core_config_path.exists() {
            return Err(invalid());
        }
        if let Some(reference) = self
            .journal
            .current()
            .filter(|value| value.web_network_digest.is_some())
        {
            let path = self
                .template
                .web_network_config_path
                .as_ref()
                .ok_or_else(invalid)?;
            let bytes = storage::read(path, MAX_CONFIG_BYTES)?;
            if Some(materialize::bytes_digest(&bytes)) != reference.web_network_digest
                || bytes != materialize::web_network_bytes(&self.template, reference)?
            {
                return Err(invalid());
            }
        }
        Ok(())
    }

    pub(super) fn sync_acknowledgement(&mut self) -> p::Result<()> {
        if !self
            .template
            .configuration_ack_path
            .try_exists()
            .map_err(|_| invalid())?
        {
            return Ok(());
        }
        let ack = storage::json::<p::ProductConfigAcknowledgement>(
            &self.template.configuration_ack_path,
            4096,
        )?;
        ack.validate()?;
        if ack.install_ref != self.template.install_ref || ack.revision > self.state.revision {
            return Err(invalid());
        }
        if ack.revision == self.state.revision {
            self.acknowledge(ack)?;
        }
        Ok(())
    }

    pub(super) fn response(
        &mut self,
        operation: String,
        applied: bool,
    ) -> p::Result<p::ProductConfigResponse> {
        Ok(p::ProductConfigResponse {
            schema_version: p::PRODUCT_CONFIG_SCHEMA_VERSION,
            view: self.snapshot()?,
            applied,
            operation_id: Some(operation),
            core_activation: None,
        })
    }

    pub(super) fn import_legacy(&mut self) -> p::Result<()> {
        materialize::import_legacy(self)
    }

    pub(super) fn verify_installed_file(&self, state: &ConfigState) -> p::Result<()> {
        if let (Some(current), Some(expected)) = (&state.worker, &self.installed_file) {
            if current != expected {
                return Err(invalid());
            }
        }
        Ok(())
    }
}
