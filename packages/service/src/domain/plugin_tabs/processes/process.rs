//! One long-running command: spawned as the leader of its own process group,
//! its output kept as a short tail, and its whole tree stopped when asked, or
//! once its grant is revoked.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::ExitStatus;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use tokio::io::{AsyncRead, BufReader};
use tokio::process::Child;
use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::models::{
    PluginPageProcess, PluginPageProcessEnd, PluginPageProcessState, PluginPageProcessesChanged,
};
use crate::domain::agents::acp::process_tree::ProcessTreeControl;
use crate::domain::agents::providers::installed::managed::process_policy::{
    long_lived_managed_command, managed_process_tree_policy, ManagedProcessPolicyError,
    ManagedProcessPolicyErrorCode, MANAGED_MAX_STDERR_LINE_BYTES,
};
use crate::domain::plugin_tabs::activity::cut;
use crate::domain::plugin_tabs::backend::lines::{next_line, Line};
use crate::domain::plugin_tabs::exec::now;
use crate::domain::plugin_tabs::grants::{Grant, GrantStore};
use crate::domain::restart_continuations::{forget_agent_process, record_agent_process};
use crate::shared::discard::{cleanup, IgnoreClosed, KeepFirst};

const OUTPUT_LINES: usize = 200;
const OUTPUT_LINE_CHARS: usize = 2_000;
/// The page reads every tail again each time one moves.
pub(super) const OUTPUT_BYTES: usize = 32 * 1024;
/// How long a stopped process is given to exit before its tree is killed.
const TERMINATE_GRACE: Duration = Duration::from_secs(3);
/// How long the last lines of an ended process may take to be read.
const DRAIN_GRACE: Duration = Duration::from_millis(500);
/// Upper bound on one stop: its grace, the kill and the last lines.
pub(super) const STOP_DEADLINE: Duration = Duration::from_secs(8);
/// The orphan ledger is keyed by agent session; a page has none.
const NO_SESSION: i64 = 0;

/// Who hears that one page's processes changed.
#[derive(Clone)]
pub(super) struct Changes {
    pub plugin_id: String,
    /// One started, is stopping or ended: every client of the service.
    pub app: broadcast::Sender<PluginPageProcessesChanged>,
    /// The same, and every line written: the page's own socket.
    pub page: watch::Sender<()>,
}

impl Changes {
    pub fn state(&self) {
        let plugin_id = self.plugin_id.clone();
        self.app
            .send(PluginPageProcessesChanged { plugin_id })
            .ignore_closed();
        self.output();
    }

    fn output(&self) {
        self.page.send_replace(());
    }
}

pub(super) struct Process {
    pub id: String,
    changes: Changes,
    program: String,
    args: Vec<String>,
    pid: u32,
    started_at: String,
    output: Mutex<VecDeque<String>>,
    stop: CancellationToken,
    stop_reason: OnceLock<PluginPageProcessEnd>,
    ended: OnceLock<Ended>,
    /// Cancelled once it has exited and its tree was cleaned up.
    pub exited: CancellationToken,
}

struct Ended {
    at: String,
    instant: Instant,
    reason: PluginPageProcessEnd,
    exit_code: Option<i32>,
}

/// A command line that passed every check.
pub struct CommandLine {
    pub program: String,
    pub args: Vec<String>,
    pub executable: PathBuf,
    pub cwd: PathBuf,
}

impl Process {
    pub fn is_live(&self) -> bool {
        self.ended.get().is_none()
    }

    pub fn ended_at(&self) -> Option<Instant> {
        self.ended.get().map(|ended| ended.instant)
    }

    /// Ask it to stop; the first reason given wins.
    pub fn request_stop(&self, reason: PluginPageProcessEnd) {
        self.stop_reason.keep_first(reason);
        self.stop.cancel();
        self.changes.state();
    }

    /// Record how it ended; the first record wins.
    pub fn end(&self, reason: PluginPageProcessEnd, exit_code: Option<i32>) {
        self.ended.keep_first(Ended {
            at: now(),
            instant: Instant::now(),
            reason,
            exit_code,
        });
    }

    /// Whether it ended with part of its tree still there.
    pub fn stop_failed(&self) -> bool {
        self.ended
            .get()
            .is_some_and(|ended| ended.reason == PluginPageProcessEnd::StopFailed)
    }

    pub fn snapshot(&self) -> PluginPageProcess {
        let ended = self.ended.get();
        PluginPageProcess {
            id: self.id.clone(),
            program: self.program.clone(),
            args: self.args.clone(),
            pid: self.pid,
            state: match ended {
                Some(_) => PluginPageProcessState::Exited,
                None if self.stop.is_cancelled() => PluginPageProcessState::Stopping,
                None => PluginPageProcessState::Running,
            },
            started_at: self.started_at.clone(),
            ended_at: ended.map(|ended| ended.at.clone()),
            end_reason: ended.map(|ended| ended.reason),
            exit_code: ended.and_then(|ended| ended.exit_code),
            output: self.lines().iter().cloned().collect(),
        }
    }

    fn push(&self, line: &str) {
        let mut lines = self.lines();
        lines.push_back(cut(line, OUTPUT_LINE_CHARS).into_owned());
        while lines.len() > OUTPUT_LINES
            || lines.iter().map(String::len).sum::<usize>() > OUTPUT_BYTES
        {
            lines.pop_front();
        }
    }

    fn lines(&self) -> MutexGuard<'_, VecDeque<String>> {
        // One push or copy at a time: a panic leaves whole lines.
        self.output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Start `line` for the page holding `grant`, which it runs under: whatever
/// revokes the page's grants stops it.
pub(super) fn spawn(
    line: CommandLine,
    grant: Grant,
    grants: GrantStore,
    changes: Changes,
) -> Result<Arc<Process>, ManagedProcessPolicyError> {
    let mut command = long_lived_managed_command(&line.executable, &line.cwd)?;
    command.args(&line.args);
    let tree = ProcessTreeControl::prepare(&mut command, managed_process_tree_policy())
        .map_err(|error| cannot_start(format!("it cannot be contained: {error}")))?;
    let mut child = command
        .spawn()
        .map_err(|error| cannot_start(error.to_string()))?;
    let attached = tree.attach(&child).map_err(|error| error.to_string());
    let (Ok(()), Some(pid), Some(stdout), Some(stderr)) = (
        &attached,
        child.id(),
        child.stdout.take(),
        child.stderr.take(),
    ) else {
        cleanup(child.start_kill(), "kill an uncontained page process");
        let reason = attached.err().unwrap_or("its output is unavailable".into());
        return Err(cannot_start(reason));
    };
    let process = Arc::new(Process {
        id: uuid::Uuid::new_v4().to_string(),
        changes,
        program: line.program,
        args: line.args,
        pid,
        started_at: now(),
        output: Mutex::default(),
        stop: CancellationToken::new(),
        stop_reason: OnceLock::new(),
        ended: OnceLock::new(),
        exited: CancellationToken::new(),
    });
    let readers = [
        tokio::spawn(read(stdout, process.clone())),
        tokio::spawn(read(stderr, process.clone())),
    ];
    let supervised = process.clone();
    tokio::spawn(async move {
        // A service killed outright cannot stop it: the next start does. Off
        // the path of a stop, which must not wait for the database.
        let ledger = tokio::spawn(record_agent_process(NO_SESSION, supervised.pid));
        supervise(child, tree, &supervised, &grant.revoked, readers).await;
        grants.revoke_key(&grant.key);
        supervised.changes.state();
        supervised.exited.cancel();
        // Kept when part of it survived: the next start tries again, which
        // works while the process itself is what is left.
        if !supervised.stop_failed() {
            match ledger.await {
                Ok(entry) => forget_agent_process(entry).await,
                Err(error) => tracing::warn!(%error, "page process ledger task failed"),
            }
        }
    });
    Ok(process)
}

fn cannot_start(message: String) -> ManagedProcessPolicyError {
    ManagedProcessPolicyError {
        code: ManagedProcessPolicyErrorCode::ProcessSpawnFailed,
        message,
    }
}

async fn read(reader: impl AsyncRead + Unpin, process: Arc<Process>) {
    let mut reader = BufReader::new(reader);
    loop {
        match next_line(&mut reader, MANAGED_MAX_STDERR_LINE_BYTES).await {
            Ok(Some(Line::Text(line))) => process.push(&String::from_utf8_lossy(&line)),
            Ok(Some(Line::TooLong)) => process.push("[cadencr] dropped a line that is too long"),
            Ok(None) => return,
            Err(error) => {
                process.push(&format!("[cadencr] its output could not be read: {error}"));
                return;
            }
        }
        process.changes.output();
    }
}

/// Wait for the process to exit or be stopped, leave nothing of its tree
/// behind, and record how it ended.
async fn supervise(
    mut child: Child,
    tree: ProcessTreeControl,
    process: &Process,
    revoked: &CancellationToken,
    readers: [JoinHandle<()>; 2],
) {
    let exited = tokio::select! {
        biased;
        status = child.wait() => Some(status),
        () = process.stop.cancelled() => None,
        () = revoked.cancelled() => {
            process.request_stop(PluginPageProcessEnd::Revoked);
            None
        }
    };
    let reason = match exited {
        Some(_) => PluginPageProcessEnd::Exited,
        None => process
            .stop_reason
            .get()
            .copied()
            .unwrap_or(PluginPageProcessEnd::Revoked),
    };
    let stopped = stop_tree(&mut child, &tree, process.pid, exited).await;
    let (reason, exit_code) = match &stopped {
        Ok(status) => (reason, status.code()),
        Err(error) => {
            process.push(&format!("[cadencr] it could not be fully stopped: {error}"));
            (PluginPageProcessEnd::StopFailed, None)
        }
    };
    drain(readers).await;
    tracing::info!(
        plugin_id = process.changes.plugin_id,
        pid = process.pid,
        ?reason,
        exit_code,
        "page process ended"
    );
    process.end(reason, exit_code);
}

async fn stop_tree(
    child: &mut Child,
    tree: &ProcessTreeControl,
    pid: u32,
    exited: Option<std::io::Result<ExitStatus>>,
) -> std::io::Result<ExitStatus> {
    match exited {
        Some(status) => {
            tree.cleanup_after_exit(Some(pid)).await?;
            status
        }
        None => tree.terminate(child, TERMINATE_GRACE).await,
    }
}

/// Let the readers take the last lines; one held open past the grace is cut.
async fn drain(readers: [JoinHandle<()>; 2]) {
    let deadline = tokio::time::Instant::now() + DRAIN_GRACE;
    for mut reader in readers {
        if tokio::time::timeout_at(deadline, &mut reader)
            .await
            .is_err()
        {
            reader.abort();
        }
    }
}
