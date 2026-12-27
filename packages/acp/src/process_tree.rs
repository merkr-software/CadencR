//! Opt-in operating-system process-tree ownership for ACP subprocesses.
//!
//! This is lifecycle containment, not a filesystem or network sandbox.

use std::io;
use std::process::ExitStatus;
use std::time::Duration;

use tokio::process::{Child, Command};

#[cfg(windows)]
use super::process_tree_windows as windows_job;
#[cfg(windows)]
use cadencr_process::process_group::wait_bounded;

#[cfg(unix)]
const GROUP_DRAIN_TIMEOUT: Duration = Duration::from_secs(1);

/// Resource ceilings carried by an isolated managed process tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpProcessTreeLimits {
    /// Per-process Unix CPU time or aggregate Windows Job CPU time.
    pub cpu_time_seconds: u64,
    /// Linux per-process address space or aggregate Windows Job memory.
    pub memory_bytes: u64,
    /// Enforced by Windows Jobs; explicitly unavailable on Unix.
    pub max_processes: u32,
}

/// Provider-neutral subprocess ownership policy.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum AcpProcessTreePolicy {
    /// Preserve the established built-in provider behavior.
    #[default]
    Inherit,
    /// Own the provider's process tree and terminate descendants on shutdown,
    /// with the resource ceilings of a managed package.
    Isolated(AcpProcessTreeLimits),
    /// Own the provider's process tree and terminate descendants on shutdown,
    /// without resource ceilings.
    ///
    /// A provider installed outside the managed package store is still a
    /// process the host starts and stops, so it must not outlive its session.
    /// It must not inherit the managed ceilings either: those bound a package
    /// the host did not build, and would kill a long interactive session.
    Grouped,
}

pub struct ProcessTreeControl {
    policy: AcpProcessTreePolicy,
    session: Option<cli_discovery::ChildSession>,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
}

impl ProcessTreeControl {
    pub fn prepare(command: &mut Command, policy: AcpProcessTreePolicy) -> io::Result<Self> {
        Self::prepare_with_session(command, policy, None)
    }

    pub(super) fn prepare_with_session(
        command: &mut Command,
        policy: AcpProcessTreePolicy,
        session: Option<cli_discovery::ChildSession>,
    ) -> io::Result<Self> {
        validate_policy(policy)?;
        if session.is_none() {
            prepare_command(command, policy)?;
        }
        #[cfg(windows)]
        let job = prepare_windows_job(policy)?;
        Ok(Self {
            policy,
            session,
            #[cfg(windows)]
            job,
        })
    }

    pub fn attach(&self, child: &Child) -> io::Result<()> {
        match self.policy {
            AcpProcessTreePolicy::Inherit => Ok(()),
            AcpProcessTreePolicy::Isolated(_) | AcpProcessTreePolicy::Grouped => {
                self.attach_isolated(child)
            }
        }
    }

    pub(super) async fn spawn(&self, mut command: Command) -> io::Result<Child> {
        match &self.session {
            Some(session) => session.spawn(command).await,
            None => command.spawn(),
        }
    }

    pub(super) async fn observe(
        &self,
        child: &mut Child,
    ) -> io::Result<cli_discovery::ObservedChildExit> {
        cli_discovery::observe_child_exit(child, self.session.as_ref()).await
    }

    pub(super) async fn reap(
        &self,
        child: &mut Child,
        pid: Option<u32>,
        observed: cli_discovery::ObservedChildExit,
    ) -> io::Result<ExitStatus> {
        let status = observed.reap(child, self.session.as_ref()).await;
        if self.session.is_none() {
            let cleanup = self.cleanup_after_exit(pid).await;
            return status.and_then(|status| cleanup.map(|()| status));
        }
        status
    }

    pub async fn terminate(&self, child: &mut Child, grace: Duration) -> io::Result<ExitStatus> {
        if let Some(session) = &self.session {
            if matches!(
                self.policy,
                AcpProcessTreePolicy::Isolated(_) | AcpProcessTreePolicy::Grouped
            ) {
                return session.terminate(child, grace).await;
            }
            child.start_kill()?;
            return cli_discovery::wait_for_child(child, Some(session)).await;
        }
        match self.policy {
            AcpProcessTreePolicy::Inherit => {
                child.start_kill()?;
                child.wait().await
            }
            AcpProcessTreePolicy::Isolated(_) | AcpProcessTreePolicy::Grouped => {
                self.terminate_isolated(child, grace).await
            }
        }
    }

    pub async fn cleanup_after_exit(&self, pid: Option<u32>) -> io::Result<()> {
        match self.policy {
            AcpProcessTreePolicy::Inherit => Ok(()),
            AcpProcessTreePolicy::Isolated(_) | AcpProcessTreePolicy::Grouped => {
                #[cfg(unix)]
                {
                    match pid {
                        Some(pid) => {
                            cadencr_process::process_group::kill_group_after_leader_exit_and_drain(
                                pid,
                                GROUP_DRAIN_TIMEOUT,
                            )
                            .await
                        }
                        None => Ok(()),
                    }
                }
                #[cfg(not(unix))]
                {
                    cleanup_isolated(self, pid)
                }
            }
        }
    }

    #[cfg(unix)]
    fn attach_isolated(&self, child: &Child) -> io::Result<()> {
        child
            .id()
            .ok_or_else(|| io::Error::other("isolated child has no process id"))?;
        Ok(())
    }

    #[cfg(windows)]
    fn attach_isolated(&self, child: &Child) -> io::Result<()> {
        windows_job::attach(self.job.as_ref(), child)
    }

    #[cfg(not(any(unix, windows)))]
    fn attach_isolated(&self, _child: &Child) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "isolated process trees are unavailable on this platform",
        ))
    }

    #[cfg(unix)]
    async fn terminate_isolated(
        &self,
        child: &mut Child,
        grace: Duration,
    ) -> io::Result<ExitStatus> {
        cadencr_process::process_group::terminate_process_group(child, grace).await
    }

    #[cfg(windows)]
    async fn terminate_isolated(
        &self,
        child: &mut Child,
        grace: Duration,
    ) -> io::Result<ExitStatus> {
        windows_job::terminate(self.job.as_ref())?;
        wait_bounded(child, grace).await
    }

    #[cfg(not(any(unix, windows)))]
    async fn terminate_isolated(
        &self,
        _child: &mut Child,
        _grace: Duration,
    ) -> io::Result<ExitStatus> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "isolated process trees are unavailable on this platform",
        ))
    }
}

fn validate_policy(policy: AcpProcessTreePolicy) -> io::Result<()> {
    let AcpProcessTreePolicy::Isolated(limits) = policy else {
        return Ok(());
    };
    if limits.cpu_time_seconds == 0 || limits.memory_bytes == 0 || limits.max_processes == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "isolated process-tree limits must be positive",
        ));
    }
    Ok(())
}

fn prepare_command(
    #[cfg_attr(not(unix), allow(unused_variables))] command: &mut Command,
    policy: AcpProcessTreePolicy,
) -> io::Result<()> {
    if matches!(policy, AcpProcessTreePolicy::Inherit) {
        return Ok(());
    }
    #[cfg(unix)]
    {
        cadencr_process::process_group::lead_new_process_group(command);
        Ok(())
    }
    #[cfg(windows)]
    {
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "isolated process trees are unavailable on this platform",
    ))
}

#[cfg(windows)]
fn cleanup_isolated(control: &ProcessTreeControl, _pid: Option<u32>) -> io::Result<()> {
    windows_job::terminate(control.job.as_ref())
}

#[cfg(not(any(unix, windows)))]
fn cleanup_isolated(_control: &ProcessTreeControl, _pid: Option<u32>) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "isolated process trees are unavailable on this platform",
    ))
}

#[cfg(windows)]
fn prepare_windows_job(
    policy: AcpProcessTreePolicy,
) -> io::Result<Option<std::os::windows::io::OwnedHandle>> {
    match policy {
        AcpProcessTreePolicy::Inherit => Ok(None),
        AcpProcessTreePolicy::Isolated(limits) => windows_job::prepare(limits).map(Some),
        AcpProcessTreePolicy::Grouped => windows_job::prepare_unlimited().map(Some),
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[test]
    fn isolated_policy_prepares_a_kill_on_close_job() {
        let mut command = Command::new("cmd.exe");
        let control = ProcessTreeControl::prepare(
            &mut command,
            AcpProcessTreePolicy::Isolated(AcpProcessTreeLimits {
                cpu_time_seconds: 60,
                memory_bytes: 256 * 1024 * 1024,
                max_processes: 4,
            }),
        )
        .expect("Job Object controls should be available");
        assert!(control.job.is_some());
    }

    #[test]
    fn grouped_policy_prepares_a_kill_on_close_job_without_ceilings() {
        let mut command = Command::new("cmd.exe");
        let control = ProcessTreeControl::prepare(&mut command, AcpProcessTreePolicy::Grouped)
            .expect("Job Object controls should be available");
        assert!(control.job.is_some());
    }
}
