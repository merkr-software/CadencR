//! Orderly shutdown of the HTTP server.
//!
//! Three things have to happen in order, and the order is the whole point:
//!
//! 1. Stop admitting work. The listener closes the instant axum's shutdown
//!    future resolves, so that future does nothing but wait for the signal —
//!    anything it did first would be time spent still accepting new requests
//!    against services we are in the middle of tearing down.
//! 2. Tear down what is already running (remote listener, PTYs, agent runtimes,
//!    custom tab backends) while axum drains the requests it had already
//!    accepted. Concurrently: the
//!    teardown is what lets a live agent stream end, so serialising them would
//!    guarantee the drain runs out its grace period on every quit.
//! 3. Flush tracked provider-usage writes after the drain and teardown have
//!    finished, including a final write detached from a cancelled stream task.

use crate::shared::discard::SendIgnoreClosed;
use std::future::Future;
use std::time::Duration;

use tokio::sync::oneshot;

mod parent;

pub use parent::{watch_parent, ParentWatch};

/// How long the requests axum already accepted get to finish once the listener
/// is closed. A connection that never closes on its own — an idle WebSocket —
/// must not hold shutdown hostage, so the wait is bounded.
const DRAIN_GRACE: Duration = Duration::from_secs(3);
/// Time running clones get to stop git (`clone::run` gives it 5 s after
/// SIGTERM) and remove their staging folders.
const CLONE_SHUTDOWN_GRACE: Duration = Duration::from_secs(8);

/// The future handed to `with_graceful_shutdown`. It resolves as soon as the
/// signal arrives and does nothing else: resolving is what closes the listener,
/// so every extra await here is another moment spent accepting requests we have
/// already decided not to serve. `drain_started` fires at that same instant,
/// which is what tells the caller the HTTP drain has begun.
///
/// With a [`ParentWatch`] (the desktop shell passes `--exit-with-parent`),
/// the shell's exit is a signal too.
pub async fn stop_admitting_on_signal(
    drain_started: oneshot::Sender<()>,
    parent: Option<ParentWatch>,
) {
    match parent {
        Some(parent) => tokio::select! {
            _ = wait_for_signal() => {},
            _ = parent.exited() => {
                tracing::info!("The desktop shell exited (stdin closed)");
            },
        },
        None => wait_for_signal().await,
    }
    tracing::info!("Shutdown signal received, shutting down gracefully...");
    drain_started.send_ignore_closed(());
}

/// What plugins run on this computer: tabs' backends and pages' commands.
pub struct PluginProcesses {
    pub backends: crate::domain::plugin_tabs::backend::BackendSupervisor,
    pub commands: crate::domain::plugin_tabs::processes::ProcessStore,
}

impl PluginProcesses {
    async fn shutdown(&self) {
        tokio::join!(self.backends.shutdown(), self.commands.shutdown());
    }
}

/// Serve until shutdown while tearing down background work alongside the
/// bounded HTTP drain.
pub async fn serve_then_shutdown<S>(
    server: S,
    drain_started: oneshot::Receiver<()>,
    pty_manager: crate::domain::terminal::service::PtyManager,
    remote: std::sync::Arc<crate::domain::remote::RemoteController>,
    plugin_processes: PluginProcesses,
    write_pool: sqlx::SqlitePool,
    clone_jobs: crate::domain::projects::clone::jobs::CloneJobRegistry,
) -> std::io::Result<()>
where
    S: std::future::IntoFuture<Output = std::io::Result<()>>,
{
    let served = serve_then_shutdown_within(
        server,
        drain_started,
        stop_background_work(
            pty_manager,
            remote,
            plugin_processes,
            write_pool.clone(),
            clone_jobs,
        ),
        DRAIN_GRACE,
    )
    .await;
    // The HTTP drain has ended, so no accepted prompt can register a reader
    // behind this snapshot. Closing and joining readers first lets them consume
    // final provider events; only then is the pending-write set complete.
    crate::domain::ws_session::stream_readers::shutdown(&write_pool).await;
    crate::domain::usage_stats::flush_pending_writes(&write_pool).await;
    with_cleanup_result(
        served,
        crate::shared::private_temp::remove_process_private_dir(),
    )
}

/// Reports a failed scratch cleanup through the shutdown result, keeping the
/// serve error first when both failed.
fn with_cleanup_result(
    served: std::io::Result<()>,
    cleanup: std::io::Result<()>,
) -> std::io::Result<()> {
    match (served, cleanup) {
        (served, Ok(())) => served,
        (Ok(()), Err(cleanup)) => Err(std::io::Error::new(
            cleanup.kind(),
            format!("remove private temp directory: {cleanup}"),
        )),
        (Err(served), Err(cleanup)) => Err(std::io::Error::new(
            served.kind(),
            format!("{served}; also could not remove private temp directory: {cleanup}"),
        )),
    }
}

/// Everything that keeps running after the listener closes. Nothing here is
/// reached until the drain starts — an `async fn` body does not run until it is
/// polled.
async fn stop_background_work(
    pty_manager: crate::domain::terminal::service::PtyManager,
    remote: std::sync::Arc<crate::domain::remote::RemoteController>,
    plugin_processes: PluginProcesses,
    write_pool: sqlx::SqlitePool,
    clone_jobs: crate::domain::projects::clone::jobs::CloneJobRegistry,
) {
    // Record the turns this shutdown is about to cut off before anything can
    // end them: the next start resumes them (`restart_continuations`).
    crate::domain::restart_continuations::begin_shutdown(&write_pool).await;
    // Drop the remote listener first: it has its own admission path, so it is
    // the one thing that could still start new work. Bounded internally so a
    // hung remote WS can't block quit.
    remote.stop().await;

    pty_manager.kill_all();
    // Running clones (git and its helpers stopped, their staging folders
    // removed) stop alongside the runtime servers: both are bounded, and in
    // turn they could outlast the desktop's stop grace.
    let clones = async {
        if !clone_jobs.shutdown(CLONE_SHUTDOWN_GRACE).await {
            tracing::warn!("some clones were still stopping when the service quit");
        }
    };
    let runtime = async {
        crate::domain::ws_session::runtime::prompt::close_prewarm_on_shutdown().await;
        crate::domain::agents::shutdown_runtime_servers().await;
        // Their process trees, not just their main processes (bounded).
        plugin_processes.shutdown().await;
    };
    tokio::join!(clones, runtime);
    tracing::info!("Runtime servers stopped.");
}

/// [`serve_then_shutdown`] with the teardown and grace period spelled out, so a
/// test can assert the ordering without real processes or the real timeout.
async fn serve_then_shutdown_within<S, T>(
    server: S,
    drain_started: oneshot::Receiver<()>,
    teardown: T,
    grace: Duration,
) -> std::io::Result<()>
where
    S: std::future::IntoFuture<Output = std::io::Result<()>>,
    T: Future<Output = ()>,
{
    let mut server = std::pin::pin!(server.into_future());
    let mut drain_started = drain_started;

    // The server can also stop on its own — a listener error, say — in which
    // case there is no drain left to wait for. `biased`, because on a clean quit
    // the drain finishes so fast that both branches are ready in the same poll,
    // and an unbiased select would pick between them at random: half of all
    // shutdowns would take the "stopped on its own" path.
    let stopped_on_its_own = tokio::select! {
        biased;
        _ = &mut drain_started => None,
        result = &mut server => Some(result),
    };

    let served = match stopped_on_its_own {
        Some(result) => {
            teardown.await;
            result
        }
        // Tear down alongside the drain rather than after it: the teardown is
        // what lets a live agent stream end, so serialising them would run the
        // grace period out on every quit that has a WebSocket open.
        None => {
            let (drained, ()) = tokio::join!(tokio::time::timeout(grace, &mut server), teardown);
            drained.unwrap_or_else(|_| {
                tracing::warn!("connections were still open after the shutdown grace period");
                Ok(())
            })
        }
    };
    served
}

async fn wait_for_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use super::{serve_then_shutdown_within, with_cleanup_result};
    use std::io::{Error, ErrorKind};

    #[test]
    fn cleanup_failures_reach_the_shutdown_result() {
        assert!(with_cleanup_result(Ok(()), Ok(())).is_ok());

        let cleanup_only = with_cleanup_result(
            Ok(()),
            Err(Error::new(ErrorKind::PermissionDenied, "denied")),
        )
        .unwrap_err();
        assert_eq!(cleanup_only.kind(), ErrorKind::PermissionDenied);
        assert!(cleanup_only
            .to_string()
            .contains("private temp directory: denied"));

        let both = with_cleanup_result(
            Err(Error::new(ErrorKind::AddrInUse, "listener failed")),
            Err(Error::new(ErrorKind::PermissionDenied, "denied")),
        )
        .unwrap_err();
        assert_eq!(both.kind(), ErrorKind::AddrInUse);
        assert!(both.to_string().starts_with("listener failed"));
        assert!(both.to_string().contains("denied"));

        let serve_only = with_cleanup_result(
            Err(Error::new(ErrorKind::AddrInUse, "listener failed")),
            Ok(()),
        )
        .unwrap_err();
        assert_eq!(serve_only.to_string(), "listener failed");
    }
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn tears_down_background_work_while_the_drain_runs() {
        let (drain_tx, drain_rx) = oneshot::channel();
        let (finish_tx, finish_rx) = oneshot::channel();
        let server = async move {
            let _ = finish_rx.await;
            Ok(())
        };
        let torn_down = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&torn_down);

        let served = tokio::spawn(serve_then_shutdown_within(
            server,
            drain_rx,
            async move { flag.store(true, Ordering::Relaxed) },
            Duration::from_secs(30),
        ));
        drain_tx.send(()).unwrap();
        tokio::task::yield_now().await;
        tokio::task::yield_now().await;

        // The teardown is what lets a live stream end, so it must not wait on
        // the connections it is trying to release…
        assert!(
            torn_down.load(Ordering::Relaxed),
            "background work is torn down while the drain is still running"
        );
        // The server still waits for the accepted request to finish.
        assert!(!served.is_finished(), "the server waited for the drain");

        finish_tx.send(()).unwrap();
        served.await.unwrap().unwrap();
    }

    // On a quit with nothing in flight the drain finishes in the same poll the
    // signal arrives in, so both halves of the select are ready at once. The
    // teardown has to run anyway — this is the case that leaves PTYs and agent
    // runtimes behind when it doesn't.
    #[tokio::test]
    async fn tears_down_even_when_the_drain_finishes_instantly() {
        for _ in 0..20 {
            let (drain_tx, drain_rx) = oneshot::channel();
            let torn_down = Arc::new(AtomicBool::new(false));
            let flag = Arc::clone(&torn_down);
            drain_tx.send(()).unwrap();

            serve_then_shutdown_within(
                std::future::ready(Ok(())),
                drain_rx,
                async move { flag.store(true, Ordering::Relaxed) },
                Duration::from_secs(30),
            )
            .await
            .unwrap();

            assert!(
                torn_down.load(Ordering::Relaxed),
                "background work is torn down however fast the drain completes"
            );
        }
    }

    #[tokio::test]
    async fn tears_down_when_the_server_stops_without_a_signal() {
        let (_drain_tx, drain_rx) = oneshot::channel();
        let torn_down = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&torn_down);

        // A listener error ends the server with no shutdown signal at all; the
        // processes it spawned still have to go.
        let failed = std::future::ready(Err(std::io::Error::other("listener died")));
        let served = serve_then_shutdown_within(
            failed,
            drain_rx,
            async move { flag.store(true, Ordering::Relaxed) },
            Duration::from_secs(30),
        )
        .await;

        assert!(served.is_err(), "the listener error reaches the caller");
        assert!(torn_down.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn does_not_wait_forever_on_a_connection_that_never_closes() {
        let (drain_tx, drain_rx) = oneshot::channel();

        let served = tokio::spawn(serve_then_shutdown_within(
            std::future::pending::<std::io::Result<()>>(),
            drain_rx,
            std::future::ready(()),
            Duration::from_millis(20),
        ));
        drain_tx.send(()).unwrap();

        // A connection that never closes: the grace period expires rather than
        // hanging shutdown forever.
        assert!(served.await.unwrap().is_ok());
    }
}
