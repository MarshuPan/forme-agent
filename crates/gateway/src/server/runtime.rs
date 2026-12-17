//! HTTP runtime responsibilities; no independent runtime or writer.
use super::*;

struct ServingState {
    admission: Arc<WorkAdmission>,
    release_health: Option<super::release_health::ReleaseHealth>,
    configuration_revision: Option<u64>,
}

pub(super) async fn shutdown_signal() -> p::Result<()> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .map_err(|_| p::Error("core termination signal is unavailable".into()))?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => result.map_err(|_| p::Error("core interrupt signal is unavailable".into())),
            _ = terminate.recv() => Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c()
        .await
        .map_err(|_| p::Error("core interrupt signal is unavailable".into()))
}

pub async fn serve_environment<F>(config: GatewayServerConfig, on_bound: F) -> p::Result<()>
where
    F: FnOnce(SocketAddr),
{
    serve_environment_until(
        config,
        GatewayLifecycleConfig::from_environment()?,
        move |address| {
            on_bound(address);
            Ok(())
        },
        shutdown_signal(),
    )
    .await
}

/// OS service hosts supply their authenticated control signal here. No HTTP
/// route can manufacture this signal or construct a second brain runtime.
pub async fn serve_environment_until<F, S>(
    config: GatewayServerConfig,
    lifecycle: GatewayLifecycleConfig,
    on_bound: F,
    shutdown: S,
) -> p::Result<()>
where
    F: FnOnce(SocketAddr) -> p::Result<()>,
    S: Future<Output = p::Result<()>>,
{
    config.validate()?;
    lifecycle.validate()?;
    let runtime = Arc::new(ProductionRuntimeBuilder::from_environment()?.build()?);
    serve_runtime_until(config, runtime, lifecycle, on_bound, shutdown).await
}

/// Same production runtime and drain semantics, with explicit installed inputs.
/// No environment configuration or credential fallback is read on this path.
pub async fn serve_managed_until<F, S>(
    config: CoreServiceConfig,
    on_bound: F,
    shutdown: S,
) -> p::Result<()>
where
    F: FnOnce(SocketAddr) -> p::Result<()>,
    S: Future<Output = p::Result<()>>,
{
    let transport = config.transport()?;
    let mut configuration_ack = config.configuration_ack();
    let configuration_ack_path = config.transport.configuration_ack_path.clone();
    let work_admission_path = config.transport.work_admission_path.clone();
    let release_binding = config.transport.release_binding.clone();
    let release_admission_path = config.transport.release_admission_path.clone();
    let release_readiness_path = config.transport.release_readiness_path.clone();
    let brain_readiness_path = config.transport.brain_readiness_path.clone();
    let release_image = super::release_admission::current_image(release_binding.as_ref())?;
    let lifecycle = GatewayLifecycleConfig {
        schema_version: p::SchemaVersion(1),
        drain_timeout: Duration::from_millis(config.drain_timeout_ms),
    };
    let runtime = Arc::new(ProductionRuntimeBuilder::from_managed_config(config.brain)?.build()?);
    if let Some(acknowledgement) = &mut configuration_ack {
        let manifest = runtime.manifest();
        acknowledgement.data_identity = Some(p::ProductDataAcknowledgement {
            schema_version: p::SchemaVersion(1),
            owner_digest: manifest.owner_digest.clone(),
            store_identity: manifest.store_identity.clone(),
            execution_fence_digest: runtime
                .services()
                .store
                .restored_execution_fence()?
                .map(|fence| fence.digest())
                .transpose()?,
            composition_digest: manifest.digest.clone(),
        });
    }
    let admission = match (work_admission_path.as_deref(), configuration_ack.as_ref()) {
        (Some(path), Some(ack)) => super::maintenance_admission::managed_admission(
            path.to_owned(),
            ack.install_ref.clone(),
            ack.revision,
            ack.data_identity
                .clone()
                .ok_or_else(|| p::Error("managed data readiness is missing".into()))?,
        ),
        _ if runtime
            .services()
            .store
            .restored_execution_fence()?
            .is_some() =>
        {
            return Err(p::Error(
                "restored managed core requires lifecycle admission".into(),
            ))
        }
        _ => WorkAdmission::default(),
    };
    let release_readiness = match (release_binding, release_admission_path, release_image) {
        (Some(binding), Some(path), Some(image)) => {
            let ack = configuration_ack.as_ref().ok_or_else(|| {
                p::Error("release configuration acknowledgement is missing".into())
            })?;
            let readiness = p::ProductReleaseReadiness {
                schema_version: p::SchemaVersion(1),
                binding: binding.clone(),
                config_revision: ack.revision,
                actual_image_digest: image,
                data_identity: ack
                    .data_identity
                    .clone()
                    .ok_or_else(|| p::Error("release data readiness is missing".into()))?,
            };
            readiness.validate()?;
            Some((
                readiness,
                super::release_admission::managed_admission(path, binding),
            ))
        }
        _ => None,
    };
    let (release_readiness, admission) = match release_readiness {
        Some((readiness, hold)) => (Some(readiness), admission.and(hold)),
        None => (None, admission),
    };
    let release_health = release_readiness
        .as_ref()
        .map(|readiness| {
            super::release_health::ReleaseHealth::new(readiness.clone(), &transport.token)
        })
        .transpose()?;
    let configuration_revision = configuration_ack.as_ref().map(|ack| ack.revision);
    let brain_readiness =
        super::observability::runtime_readiness_view(&runtime, configuration_revision)?;
    serve_with_admission_until(
        transport,
        runtime,
        lifecycle,
        move |address| {
            if let Some(path) = brain_readiness_path.as_deref() {
                super::managed_config::write_product_fact(path, &brain_readiness)?;
            }
            if let (Some(path), Some(readiness)) = (
                release_readiness_path.as_deref(),
                release_readiness.as_ref(),
            ) {
                super::managed_config::write_product_fact(path, readiness)?;
            }
            if let (Some(path), Some(acknowledgement)) = (
                configuration_ack_path.as_deref(),
                configuration_ack.as_ref(),
            ) {
                super::managed_config::write_configuration_ack(path, acknowledgement)?;
            }
            on_bound(address)?;
            Ok(())
        },
        shutdown,
        ServingState {
            admission: Arc::new(admission),
            release_health,
            configuration_revision,
        },
    )
    .await
}

pub(super) async fn serve_runtime_until<F, S>(
    config: GatewayServerConfig,
    runtime: Arc<ProductionRuntime>,
    lifecycle: GatewayLifecycleConfig,
    on_bound: F,
    shutdown: S,
) -> p::Result<()>
where
    F: FnOnce(SocketAddr) -> p::Result<()>,
    S: Future<Output = p::Result<()>>,
{
    serve_with_admission_until(
        config,
        runtime,
        lifecycle,
        on_bound,
        shutdown,
        ServingState {
            admission: Arc::new(WorkAdmission::default()),
            release_health: None,
            configuration_revision: None,
        },
    )
    .await
}

#[cfg(test)]
pub(super) async fn serve_browser_fixture<F, S>(
    config: GatewayServerConfig,
    runtime: Arc<ProductionRuntime>,
    lifecycle: GatewayLifecycleConfig,
    on_bound: F,
    shutdown: S,
) -> p::Result<()>
where
    F: FnOnce(SocketAddr) -> p::Result<()>,
    S: Future<Output = p::Result<()>>,
{
    // Explicit test configuration for the temporary standalone browser harness.
    serve_with_admission_until(
        config,
        runtime,
        lifecycle,
        on_bound,
        shutdown,
        ServingState {
            admission: Arc::new(WorkAdmission::default()),
            release_health: None,
            configuration_revision: Some(1),
        },
    )
    .await
}

async fn serve_with_admission_until<F, S>(
    config: GatewayServerConfig,
    runtime: Arc<ProductionRuntime>,
    lifecycle: GatewayLifecycleConfig,
    on_bound: F,
    shutdown: S,
    serving: ServingState,
) -> p::Result<()>
where
    F: FnOnce(SocketAddr) -> p::Result<()>,
    S: Future<Output = p::Result<()>>,
{
    config.validate()?;
    lifecycle.validate()?;
    if runtime.owner().0 != config.owner.0 {
        return Err(p::Error(
            "gateway owner does not match the production runtime owner".into(),
        ));
    }
    if runtime.manifest().agent_profile != config.agent_profile {
        return Err(p::Error(
            "gateway agent profile does not match the production runtime profile".into(),
        ));
    }
    if runtime.config().scheduler_enabled != config.scheduler_enabled
        || runtime.config().scheduler != config.scheduler
    {
        return Err(p::Error(
            "gateway scheduler configuration does not match the production runtime".into(),
        ));
    }
    let harness = runtime.harness();
    if config.scheduler_enabled {
        SchedulerService::recover(harness.as_ref(), now_ms())?;
    }
    let gateway = Arc::new(LocalGateway::from_production_runtime(runtime.clone())?);
    let listener = tokio::net::TcpListener::bind(SocketAddr::new(config.bind, config.port))
        .await
        .map_err(|error| p::Error(format!("failed to bind local gateway: {error}")))?;
    let address = listener
        .local_addr()
        .map_err(|error| p::Error(format!("failed to read local gateway address: {error}")))?;
    if !address.ip().is_loopback() {
        return Err(p::Error(
            "local gateway resolved to a non-loopback address".into(),
        ));
    }
    let admission = serving.admission;
    let _close_on_drop = CloseAdmissionOnDrop(admission.clone());
    let state = Arc::new(HttpState {
        gateway,
        runtime: runtime.clone(),
        owner: config.owner.clone(),
        token: config.token.clone(),
        origin: format!("http://{address}"),
        rate: Mutex::new(RateWindow::new()),
        event_reads: Mutex::new(RateWindow::new()),
        subscriptions: Arc::new(tokio::sync::Semaphore::new(16)),
        max_requests_per_minute: config.max_requests_per_minute,
        max_body_bytes: config.max_body_bytes,
        admission: admission.clone(),
        release_health: serving.release_health,
        configuration_revision: serving.configuration_revision,
        channel_ingress: config.channel_ingress.clone(),
        web_bridge: super::web_bridge::WebBridgeState::open(
            config.install_ref.clone(),
            config.web_bridge_token.clone(),
            config.web_assertion_verifying_key,
            config.web_session_fence_path.as_deref(),
            &config.owner,
        )?,
    });
    let app = router(state, &config);
    tokio::pin!(shutdown);
    // A service stopped during startup must not announce readiness or claim a
    // scheduler window after the controller has already requested shutdown.
    tokio::select! {
        biased;
        result = &mut shutdown => return result,
        _ = std::future::ready(()) => {}
    }
    on_bound(address)?;
    // One background task drives the runtime's shared scheduler pass: due
    // intentions and the owner-brain tick both run through the same harness.
    let cognition = &runtime.config().cognition;
    let scheduler_task = if config.scheduler_enabled || cognition.tick_enabled {
        let scheduler = runtime.clone();
        let scheduler_admission = admission.clone();
        let tick = Duration::from_millis(if config.scheduler_enabled {
            config.scheduler.tick.0.min(cognition.tick_interval.0)
        } else {
            cognition.tick_interval.0
        });
        Some(tokio::spawn(async move {
            let mut interval = tokio::time::interval(tick);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    biased;
                    _ = scheduler_admission.stopped() => break,
                    _ = interval.tick() => {}
                }
                let Ok(lease) = scheduler_admission.acquire() else {
                    continue;
                };
                let scheduler = scheduler.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let _lease = lease;
                    scheduler.scheduler_pass(now_ms())
                })
                .await;
            }
        }))
    } else {
        None
    };
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
    let server = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = stop_rx.await;
        })
        .into_future();
    tokio::pin!(server);
    let (server_finished, stop_result) = tokio::select! {
        result = &mut shutdown => (false, result),
        result = &mut server => (true, result.map_err(|error| p::Error(format!("local gateway server failed: {error}")))),
    };
    // The same lock fences both HTTP blocking work and scheduler claims. A
    // timed-out HTTP request retains its lease inside the blocking operation.
    admission.close()?;
    let _ = stop_tx.send(());
    let deadline = tokio::time::Instant::now() + lifecycle.drain_timeout;
    let settle_work = async {
        admission.idle().await?;
        if let Some(task) = scheduler_task {
            task.await
                .map_err(|_| p::Error("core scheduler did not settle".into()))?;
        }
        let drain_runtime = runtime.clone();
        let limit = deadline.into_std();
        tokio::task::spawn_blocking(move || drain_runs(drain_runtime, limit))
            .await
            .map_err(|_| p::Error("core run drain did not settle".into()))??;
        Ok::<_, p::Error>(())
    };
    let settle_http = async {
        if !server_finished {
            server
                .await
                .map_err(|error| p::Error(format!("local gateway shutdown failed: {error}")))?;
        }
        Ok::<_, p::Error>(())
    };
    // Keep polling graceful shutdown while work drains, so the listener closes
    // immediately rather than waiting behind an in-flight model or tool call.
    let drain = async {
        tokio::try_join!(settle_http, settle_work)?;
        Ok::<_, p::Error>(())
    };
    tokio::time::timeout_at(deadline, drain)
        .await
        .map_err(|_| {
            p::Error("core shutdown deadline exceeded; normal startup recovery is required".into())
        })??;
    stop_result
}

pub(super) fn drain_runs(runtime: Arc<ProductionRuntime>, deadline: Instant) -> p::Result<()> {
    let harness = runtime.harness();
    loop {
        if Instant::now() >= deadline {
            return Err(p::Error(
                "core run drain deadline exceeded; recovery is required".into(),
            ));
        }
        let runs = GatewayControl::list_runs(harness.as_ref())?;
        if runs
            .iter()
            .any(|run| matches!(run.status, p::RunStatus::Accepted | p::RunStatus::Running))
        {
            std::thread::sleep(Duration::from_millis(10));
            continue;
        }
        // Waiting includes persisted approval/unknown outcomes. Do not turn
        // either into an aborted or completed run just to make service stop.
        let sessions = runs
            .into_iter()
            .map(|run| run.session)
            .collect::<std::collections::BTreeSet<_>>();
        for session in sessions {
            AgentHarness::drain(harness.as_ref(), session)?;
        }
        return Ok(());
    }
}

pub(super) struct CloseAdmissionOnDrop(Arc<WorkAdmission>);

impl Drop for CloseAdmissionOnDrop {
    fn drop(&mut self) {
        let _ = self.0.close();
    }
}
