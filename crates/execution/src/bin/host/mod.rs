//! Host process composition and bounded listener lifecycle.
mod bootstrap;
mod channel_settings_routes;
pub(super) mod config;
mod desktop_routes;
pub(super) mod http;
mod legacy_recovery_routes;
mod lifecycle;
mod listener;
mod mcp_program_routes;
#[cfg(windows)]
mod mcp_programs;
mod mcp_settings_routes;
mod plugin_settings_routes;
mod recovery_capabilities;
mod recovery_routes;
#[cfg(windows)]
mod service;
mod startup;
#[cfg(windows)]
mod updater_service;
pub(super) mod worker_routes;

use std::io::Write;
use std::net::{SocketAddr, TcpListener};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::Duration;

use config::*;
#[cfg(windows)]
use forme_execution::installed::WindowsAgentExecutionListener;
use forme_execution::installed::{ProductConfigStore, ProductHostBroker};
use forme_protocol as p;
use http::handle_connection;

pub(super) fn run() -> p::Result<()> {
    let launch = launch_from_args(std::env::args_os().skip(1))?;
    let launch = match launch {
        Launch::RecoveryCapabilities => return recovery_capabilities::run(),
        Launch::InspectLegacyRepairSource {
            installation,
            operation,
        } => {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
                .ok_or_else(|| p::Error("inspection clock is unavailable".into()))?;
            let source = forme_execution::installed::inspect_existing_legacy_source(
                &installation,
                &operation,
                now,
            )?;
            serde_json::to_writer(std::io::stdout().lock(), &source)
                .map_err(|_| p::Error("inspection output is unavailable".into()))?;
            println!();
            return Ok(());
        }
        Launch::VerifyRelease {
            root,
            trust,
            target,
        } => {
            let config = forme_execution::installed::ReleaseStagingConfig::load(&trust)?;
            let digest = forme_execution::installed::ReleaseStager::verify_directory(
                &root, &config, target,
            )?;
            println!(
                "{}",
                serde_json::json!({ "schema_version": 1, "release_digest": digest,
                "verification": "signature_and_closed_content", "native_installation": "not_performed" })
            );
            return Ok(());
        }
        launch => launch,
    };
    #[cfg(windows)]
    {
        match launch {
            Launch::DevelopmentConfig(path) => run_foreground(Launch::DevelopmentConfig(path)),
            Launch::InstallService(path) => service::install(&path),
            Launch::UninstallService(path) => service::uninstall(&path),
            Launch::ReleaseUpdater(_) => updater_service::dispatch().map_err(|_| {
                p::Error("release updater must run under its fixed SCM service".into())
            }),
            Launch::Development { .. } | Launch::Managed(_) => match service::dispatch() {
                Ok(()) => Ok(()),
                Err(windows_service::Error::Winapi(error))
                    if error.raw_os_error() == Some(1063) =>
                {
                    run_foreground(launch)
                }
                Err(error) => Err(p::Error(format!(
                    "Windows service dispatcher failed: {error}"
                ))),
            },
            Launch::VerifyRelease { .. }
            | Launch::RecoveryCapabilities
            | Launch::InspectLegacyRepairSource { .. } => Err(p::Error(
                "offline verification cannot start a service".into(),
            )),
        }
    }
    #[cfg(not(windows))]
    match launch {
        Launch::DevelopmentConfig(path) => run_foreground(Launch::DevelopmentConfig(path)),
        Launch::Development { .. } | Launch::Managed(_) => run_foreground(launch),
        Launch::InstallService(_) | Launch::UninstallService(_) => Err(p::Error(
            "host service installation is managed by the native package manager on this platform"
                .into(),
        )),
        Launch::ReleaseUpdater(_) => Err(p::Error(
            "native independent release updater is unavailable on this platform".into(),
        )),
        Launch::VerifyRelease { .. }
        | Launch::RecoveryCapabilities
        | Launch::InspectLegacyRepairSource { .. } => Err(p::Error(
            "offline verification cannot start a service".into(),
        )),
    }
}

fn run_foreground(launch: Launch) -> p::Result<()> {
    #[cfg(windows)]
    if matches!(&launch, Launch::Managed(_)) {
        // A registered Brain SID is not proof that this process belongs to SCM.
        // Reject before loading credentials, creating journals, or binding IPC.
        return Err(p::Error(
            "managed Windows Host requires its fixed SCM service".into(),
        ));
    }
    #[cfg(not(windows))]
    let managed_service_bound = matches!(&launch, Launch::Managed(_));
    #[cfg(windows)]
    let managed_service_bound = false;
    let runtime = match launch {
        Launch::Development { process_workers } => from_environment(process_workers)?,
        Launch::DevelopmentConfig(path) => from_development_config(&path)?,
        Launch::Managed(path) => from_managed_config(&path)?,
        _ => {
            return Err(p::Error(
                "host administrative command cannot start a runtime".into(),
            ))
        }
    };
    run_host(
        foreground_shutdown()?,
        true,
        runtime,
        managed_service_bound,
        |_| {},
        || Ok(()),
        || Ok(()),
    )
}

#[cfg(unix)]
fn foreground_shutdown() -> p::Result<Option<Receiver<()>>> {
    use signal_hook::{
        consts::{SIGINT, SIGTERM},
        iterator::Signals,
    };

    let (sender, receiver) = std::sync::mpsc::channel();
    let mut signals = Signals::new([SIGINT, SIGTERM])
        .map_err(|_| p::Error("host shutdown signal registration failed".into()))?;
    std::thread::Builder::new()
        .name("forme-host-signal".into())
        .spawn(move || {
            if signals.forever().next().is_some() {
                let _ = sender.send(());
            }
        })
        .map_err(|_| p::Error("host shutdown signal worker could not start".into()))?;
    Ok(Some(receiver))
}

#[cfg(not(unix))]
fn foreground_shutdown() -> p::Result<Option<Receiver<()>>> {
    Ok(None)
}

fn run_host(
    shutdown: Option<Receiver<()>>,
    announce: bool,
    runtime: HostRuntimeConfig,
    managed_service_bound: bool,
    on_stage: impl Fn(startup::Stage),
    on_ready: impl FnOnce() -> p::Result<()>,
    on_stopping: impl FnOnce() -> p::Result<()>,
) -> p::Result<()> {
    on_stage(startup::Stage::SetupAuthority);
    let journal = runtime.journal_path.clone();
    let install_id = runtime.install_id.clone();
    let credentials = runtime.credentials.clone();
    let bootstrap = load_bootstrap_authority(
        &journal,
        &install_id,
        &credentials,
        runtime.bootstrap_config_path.as_deref(),
        &runtime.protected_paths,
    )?;
    let agent_digest = credentials
        .agent_execution()
        .map(|value| p::canonical_digest(&value))
        .transpose()?;
    on_stage(startup::Stage::ProductConfiguration);
    let product_config = runtime
        .product_config_template_path
        .as_deref()
        .map(|path| {
            ProductConfigStore::open_with_installed_placements(
                path,
                runtime.installed_file.clone(),
                runtime.installed_desktop.clone(),
            )
        })
        .transpose()?
        .map(Arc::new);
    let brain_readiness_path = if runtime.managed {
        product_config
            .as_ref()
            .map(|store| {
                store
                    .lock()
                    .map_err(|_| p::Error("brain readiness path is unavailable".into()))
                    .map(|store| store.brain_readiness_path())
            })
            .transpose()?
    } else {
        None
    };
    let has_configuration = credentials.web_configuration().is_some() && product_config.is_some();
    on_stage(startup::Stage::HostJournal);
    let mut broker = ProductHostBroker::open_with_service_manager_and_config(
        &journal,
        &install_id,
        credentials,
        runtime.target,
        runtime.active_release,
        product_config.clone(),
        forme_execution::installed::SystemServiceManager,
    )?;
    if !runtime.managed {
        broker = broker.with_automatic_core_activation(false);
    }
    if let Some(path) = brain_readiness_path {
        broker = broker.with_brain_readiness_path(path);
    }
    if let Some(stager) = runtime.release_stager {
        broker = broker.with_release_stager(stager)?;
    }
    if let Some(worker) = runtime.restore_worker {
        broker = broker.with_restore_worker(worker)?;
    }
    if let Some(updater) = runtime.release_updater {
        broker = broker.with_release_updater(updater)?;
    }
    if runtime.managed {
        if let Some(trust) = runtime.legacy_review_trust {
            broker = broker.with_native_legacy_review(trust)?;
        }
    }
    if runtime.managed {
        on_stage(startup::Stage::InstallationVerification);
        broker.record_installation_verification(
            runtime
                .installation_manifest_digest
                .clone()
                .ok_or_else(|| p::Error("managed host manifest digest is unavailable".into()))?,
            runtime
                .release_digest
                .clone()
                .ok_or_else(|| p::Error("managed host release digest is unavailable".into()))?,
        )?;
    }
    let has_agent = runtime.has_agent_endpoint && agent_digest.is_some();
    let active_release = if runtime.managed {
        broker.verified_active_release()?
    } else {
        None
    };
    #[cfg(windows)]
    let installed_mcp = mcp_programs::load(
        &journal,
        &install_id,
        product_config.clone(),
        runtime.worker_config_path.as_deref(),
        &runtime.worker_protected_paths,
        managed_service_bound,
    )?;
    #[cfg(windows)]
    if let Some(programs) = &installed_mcp {
        broker = broker.with_mcp_programs(programs.clone())?;
    }
    let desktop_authority = load_desktop_authority(
        &journal,
        &install_id,
        product_config.clone(),
        runtime.worker_config_path.as_deref(),
        managed_service_bound,
        active_release.as_ref(),
        runtime.initial_release_root.as_deref(),
    )?;
    if let Some(authority) = &desktop_authority {
        broker = broker.with_desktop_authority(authority.clone())?;
    }
    let broker = Arc::new(broker);
    on_stage(startup::Stage::Worker);
    let worker = load_worker_host(
        &journal,
        agent_digest,
        runtime.worker_config_path.as_deref(),
        runtime.development_workers,
        WorkerHostContext {
            #[cfg(windows)]
            managed_mcp: installed_mcp,
            #[cfg(windows)]
            channel_configuration: product_config,
            managed_service_bound,
            desktop_authority,
            protected_paths: &runtime.worker_protected_paths,
            active_release: active_release.as_ref(),
            initial_release_root: runtime.initial_release_root.as_deref(),
        },
    )?;
    on_stage(startup::Stage::AgentEndpoint);
    #[cfg(windows)]
    let core_image_path = active_release
        .as_ref()
        .map(|release| release.content_root().join("bin/forme-gatewayd.exe"))
        .or_else(|| runtime.core_image_path.clone());
    #[cfg(windows)]
    let mut agent_pipe = if has_agent && runtime.managed {
        Some(WindowsAgentExecutionListener::bind(
            &runtime.install_id,
            core_image_path
                .as_deref()
                .ok_or_else(|| p::Error("managed Brain image binding is unavailable".into()))?,
        )?)
    } else {
        None
    };
    #[cfg(windows)]
    let agent_pipe_connections = Arc::new(AtomicUsize::new(0));
    on_stage(startup::Stage::ManagementEndpoints);
    let mut endpoints = vec![HostEndpoint::bind(
        runtime.host_bind,
        EndpointDomain::Maintenance,
    )?];
    #[cfg(not(windows))]
    if has_agent {
        endpoints.push(HostEndpoint::bind(
            runtime.agent_execution_bind,
            EndpointDomain::AgentExecution,
        )?);
    }
    #[cfg(windows)]
    if has_agent && !runtime.managed {
        endpoints.push(HostEndpoint::bind(
            runtime.agent_execution_bind,
            EndpointDomain::AgentExecution,
        )?);
    }
    if has_configuration {
        endpoints.push(HostEndpoint::bind(
            runtime.configuration_bind,
            EndpointDomain::Configuration,
        )?);
    }
    if announce {
        for endpoint in &endpoints {
            let name = match endpoint.domain {
                EndpointDomain::Maintenance => "FORME_HOST_URL",
                EndpointDomain::AgentExecution => "FORME_AGENT_EXECUTION_URL",
                EndpointDomain::Configuration => "FORME_CONFIGURATION_URL",
            };
            println!(
                "{name}=http://{}",
                endpoint
                    .listener
                    .local_addr()
                    .map_err(|_| p::Error("host broker endpoint is unavailable".into()))?
            );
        }
        #[cfg(windows)]
        if let Some(pipe) = agent_pipe.as_ref() {
            println!("FORME_AGENT_EXECUTION_PIPE={}", pipe.name());
        }
        if let Some(path) = token_path().filter(|_| !runtime.managed) {
            println!("FORME_HOST_TOKEN_PATH={}", path.display());
        }
        let _ = std::io::stdout().flush();
    }
    on_stage(startup::Stage::Readiness);
    let startup_broker = broker.clone();
    lifecycle::serve_after_ready(
        on_ready,
        move || {
            if has_configuration && runtime.managed {
                // One bounded coordination task. Its failure stays visible in
                // product status while the same Web maintenance surface remains.
                // Development-config processes do not own an OS Brain service;
                // their tests start the disposable core explicitly.
                let _ = startup_broker.reconcile_core_startup();
            }
        },
        || {
            on_stage(startup::Stage::Serving);
            let mut checked_release = std::time::Instant::now() - Duration::from_secs(1);
            loop {
                if let Some(receiver) = shutdown.as_ref() {
                    match receiver.try_recv() {
                        Ok(()) | Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
                        Err(std::sync::mpsc::TryRecvError::Empty) => {}
                    }
                }
                if checked_release.elapsed() >= Duration::from_secs(1) {
                    broker.reconcile_release_checking()?;
                    checked_release = std::time::Instant::now();
                }
                let mut accepted = false;
                for endpoint in &mut endpoints {
                    if let Some(stream) = endpoint.accept()? {
                        accepted = true;
                        if endpoint.connections.fetch_add(1, Ordering::AcqRel) >= 16 {
                            endpoint.connections.fetch_sub(1, Ordering::AcqRel);
                            drop(stream);
                            continue;
                        }
                        let broker = broker.clone();
                        let bootstrap = bootstrap.clone();
                        let worker = worker.clone();
                        let connections = endpoint.connections.clone();
                        let domain = endpoint.domain;
                        std::thread::spawn(move || {
                            struct ConnectionGuard(Arc<AtomicUsize>);
                            impl Drop for ConnectionGuard {
                                fn drop(&mut self) {
                                    self.0.fetch_sub(1, Ordering::AcqRel);
                                }
                            }
                            let _guard = ConnectionGuard(connections);
                            let _ = handle_connection(stream, broker, worker, bootstrap, domain);
                        });
                    }
                }
                #[cfg(windows)]
                if let Some(pipe) = agent_pipe.as_mut() {
                    match pipe.try_accept() {
                        Ok(Some(stream)) => {
                            accepted = true;
                            if agent_pipe_connections.fetch_add(1, Ordering::AcqRel) >= 16 {
                                agent_pipe_connections.fetch_sub(1, Ordering::AcqRel);
                                drop(stream);
                            } else {
                                let broker = broker.clone();
                                let bootstrap = bootstrap.clone();
                                let worker = worker.clone();
                                let connections = agent_pipe_connections.clone();
                                std::thread::spawn(move || {
                                    struct ConnectionGuard(Arc<AtomicUsize>);
                                    impl Drop for ConnectionGuard {
                                        fn drop(&mut self) {
                                            self.0.fetch_sub(1, Ordering::AcqRel);
                                        }
                                    }
                                    let _guard = ConnectionGuard(connections);
                                    let _ = handle_connection(
                                        stream,
                                        broker,
                                        worker,
                                        bootstrap,
                                        EndpointDomain::AgentExecution,
                                    );
                                });
                            }
                        }
                        Ok(None) => {}
                        Err(_) => {
                            return Err(p::Error("AgentExecution named pipe accept failed".into()))
                        }
                    }
                }
                if !accepted {
                    // A single supervisor owns both listeners and shutdown. Domain
                    // connection budgets remain independent.
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            // Stop admitting connections before draining operations that already own
            // journal/worker locks. A callback returning is not proof they finished.
            let mut connections: Vec<_> = endpoints.iter().map(|e| e.connections.clone()).collect();
            #[cfg(windows)]
            connections.push(agent_pipe_connections);
            drop(endpoints);
            on_stage(startup::Stage::Draining);
            on_stopping()?;
            let deadline = std::time::Instant::now() + Duration::from_secs(60);
            while connections.iter().any(|n| n.load(Ordering::Acquire) != 0) {
                if std::time::Instant::now() >= deadline {
                    return Err(p::Error(
                        "host shutdown could not verify all accepted operations".into(),
                    ));
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Ok(())
        },
    )
}

#[derive(Clone, Copy)]
enum EndpointDomain {
    Maintenance,
    AgentExecution,
    Configuration,
}

struct HostEndpoint {
    listener: TcpListener,
    domain: EndpointDomain,
    connections: Arc<AtomicUsize>,
    retry: listener::AcceptRetry,
}

impl HostEndpoint {
    fn bind(address: SocketAddr, domain: EndpointDomain) -> p::Result<Self> {
        if !address.ip().is_loopback() {
            return Err(p::Error("host broker must remain loopback-only".into()));
        }
        let listener = TcpListener::bind(address)
            .map_err(|_| p::Error("host broker could not bind its private endpoint".into()))?;
        listener
            .set_nonblocking(true)
            .map_err(|_| p::Error("host broker nonblocking mode is unavailable".into()))?;
        Ok(Self {
            listener,
            domain,
            connections: Arc::new(AtomicUsize::new(0)),
            retry: listener::AcceptRetry::default(),
        })
    }

    fn accept(&mut self) -> p::Result<Option<std::net::TcpStream>> {
        self.retry.poll(std::time::Instant::now(), || {
            self.listener.accept().map(|(stream, _)| stream)
        })
    }
}

fn now_ms() -> p::Timestamp {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}
