use super::*;

pub(super) fn core_service_states(
    config: &ProductionRuntimeConfig,
    profile: &ModelProfile,
    registry: &ModelRegistry,
) -> Vec<RuntimeServiceState> {
    let mut states = vec![
        RuntimeServiceState::ready("authority-store"),
        RuntimeServiceState::ready("owner-brain-aggregates"),
        RuntimeServiceState::ready("model-registry"),
        RuntimeServiceState::ready("event-sourced-memory"),
        RuntimeServiceState::ready("cognitive-runtime"),
        RuntimeServiceState::ready("coordination-reasoner"),
        RuntimeServiceState::ready("orchestration-library"),
        RuntimeServiceState::ready("proactivity-engine"),
        RuntimeServiceState::ready("context-hydrator"),
        RuntimeServiceState::ready("execution-backend-registry"),
        RuntimeServiceState::ready("evaluation-verifier"),
        RuntimeServiceState::ready("federation-runtime"),
        RuntimeServiceState::ready("ecosystem-runtime"),
    ];
    if config.scheduler_enabled {
        states.push(RuntimeServiceState::ready("scheduler"));
    } else {
        states.push(RuntimeServiceState::unavailable(
            "scheduler",
            RuntimeServiceStatus::Disabled,
            "scheduler disabled by explicit configuration",
        ));
    }
    if config.cognition.tick_enabled {
        states.push(RuntimeServiceState::ready("cognitive-tick"));
    } else {
        states.push(RuntimeServiceState::unavailable(
            "cognitive-tick",
            RuntimeServiceStatus::Disabled,
            "cognitive tick disabled by explicit configuration",
        ));
    }
    if registry.is_empty() || profile.model.trim().is_empty() {
        states.push(RuntimeServiceState::unavailable(
            "model-selection",
            RuntimeServiceStatus::Blocking,
            "the default model profile is not selectable",
        ));
    }
    states
}

pub(super) fn capability_snapshot_digest(
    assembly: &CapabilityAssembly,
    service_states: &[RuntimeServiceState],
) -> p::SchemaDigest {
    let bindings = assembly
        .bindings
        .values()
        .map(|binding| {
            format!(
                "{}|{:?}|{:?}|{}|{:?}|{}",
                binding.id.0,
                binding.capability,
                binding.backend,
                binding
                    .permissions
                    .iter()
                    .map(|permission| permission.0.as_str())
                    .collect::<Vec<_>>()
                    .join(","),
                binding.risk,
                binding.scope.0
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let states = service_states
        .iter()
        .map(|state| {
            format!(
                "{}|{:?}|{}",
                state.name,
                state.status,
                state
                    .reason
                    .as_ref()
                    .map(|reason| reason.0.as_str())
                    .unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let value = format!("forme-capabilities-v2\n{bindings}\n{states}");
    p::sha256_content_digest(value.as_bytes())
}
