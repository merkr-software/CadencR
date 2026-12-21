//! Command ownership for service-hosted ACP terminals. The command can
//! finish while a worker still belongs to it, so publish its exit without
//! releasing its reserved session ID until the worker is gone or stopped.

use std::time::Duration;

use cadencr_agent_api::discard::SendIgnoreClosed;
use cli_discovery::{observe_child_exit, ChildSession};
use tokio::process::Child;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use super::supervisor::drain_pumps;
use super::{ExitOutcome, KillReply, KILL_GRACE};
use crate::runtime::terminal_io::{exit_signal, ExitInfo};

async fn pinned_session_has_work(pid: u32) -> std::io::Result<bool> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return cadencr_process::process_table::pinned_session_has_work(
        pid,
        (cadencr_acp::host::host().session_anchor)(pid),
    )
    .await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        Ok(true)
    }
}

pub(super) async fn supervise(
    mut child: Child,
    owner: ChildSession,
    mut kill_rx: mpsc::UnboundedReceiver<KillReply>,
    pumps: Vec<JoinHandle<()>>,
    exit_tx: watch::Sender<Option<ExitOutcome>>,
) {
    let pid = child.id().expect("spawned terminal owns a direct child");
    let exit = tokio::select! {
        status = observe_child_exit(&mut child, Some(&owner)) => status,
        reply = kill_rx.recv() => {
            let status = owner.terminate(&mut child, KILL_GRACE).await;
            if let Some(reply) = reply { reply.send_ignore_closed(as_result(&status)); }
            drain_pumps(pumps).await;
            exit_tx.send_replace(Some(exit_info(status)));
            return;
        }
    };
    drain_pumps(pumps).await;
    let observed = match exit {
        Ok(observed) => observed,
        Err(error) => {
            exit_tx.send_replace(Some(Err(error.to_string())));
            return;
        }
    };
    exit_tx.send_replace(Some(exit_info(Ok(observed.status()))));
    let reply = loop {
        if matches!(pinned_session_has_work(pid).await, Ok(false)) {
            break None;
        }
        tokio::select! {
            reply = kill_rx.recv() => break reply,
            _ = tokio::time::sleep(Duration::from_secs(5)) => {},
        }
    };
    let status = observed.reap(&mut child, Some(&owner)).await;
    if let Some(reply) = reply {
        reply.send_ignore_closed(as_result(&status));
    }
}

fn as_result(status: &std::io::Result<std::process::ExitStatus>) -> Result<(), String> {
    status.as_ref().map(|_| ()).map_err(ToString::to_string)
}

fn exit_info(status: std::io::Result<std::process::ExitStatus>) -> ExitOutcome {
    status
        .map(|status| ExitInfo {
            exit_code: status.code(),
            signal: exit_signal(&status),
        })
        .map_err(|error| error.to_string())
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;
    use cadencr_process::process_table::{owned_process_is_live, stop_pinned_session};
    use cli_discovery::ChildSessionObserver;
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::{Arc, OnceLock};

    #[derive(Default)]
    struct VerifyDrain {
        drained: OnceLock<u32>,
    }

    impl ChildSessionObserver for VerifyDrain {
        fn started(&self, _: u32) {}

        fn before_reap(&self, pid: u32) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
            Box::pin(async move {
                stop_pinned_session(pid).await.unwrap();
                self.drained.set(pid).expect("only one drain per terminal");
            })
        }
    }

    #[tokio::test]
    async fn natural_exit_keeps_owned_work_until_the_terminal_is_killed() {
        let observer = Arc::new(VerifyDrain::default());
        let owner = ChildSession::new(observer.clone());
        let dir = tempfile::tempdir().unwrap();
        let mut command = tokio::process::Command::new("/bin/sh");
        command
            .current_dir(dir.path())
            .args(["-c", "sleep 15 & echo $! > worker.pid; exit 7"])
            .kill_on_drop(true);
        let child = owner.spawn(command).await.unwrap();
        let leader = child.id().unwrap();
        let process = super::super::TerminalProcess::start(child, Vec::new(), Some(owner));

        let exit = tokio::time::timeout(Duration::from_secs(3), process.exit_waiter().wait())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(exit, serde_json::json!({ "exitCode": 7, "signal": null }));
        let worker = std::fs::read_to_string(dir.path().join("worker.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(pinned_session_has_work(leader).await.unwrap());
        assert!(
            owned_process_is_live(worker, leader).unwrap(),
            "worker {worker} must survive the natural exit of leader {leader}"
        );
        assert!(observer.drained.get().is_none());

        process.kill().await.unwrap();
        // The drain proves emptiness while the leader still pins the session.
        // A later scan can report work just because an unrelated PID vanished.
        assert_eq!(observer.drained.get(), Some(&leader));
        assert!(
            !owned_process_is_live(worker, leader).unwrap(),
            "worker {worker} outlived terminal/kill for session {leader}"
        );
        assert_eq!(process.exit_info().unwrap().exit_code, Some(7));
    }
}
