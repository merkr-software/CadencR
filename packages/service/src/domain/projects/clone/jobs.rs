//! In-memory clone jobs. A clone runs in its own task, which updates its
//! entry; clients poll `GET /api/projects/clone-jobs/{job_id}` (a remote
//! machine's client included) and cancel through `DELETE`. Jobs are not
//! persisted: a restart drops them and the user starts the clone again. A
//! service shutdown cancels the running ones and waits for them to stop.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;

use super::error::CloneError;
use super::progress::CloneProgress;
use super::run;
use crate::domain::projects::models::Project;

/// Finished jobs stay readable this long, for a client that polls late.
const FINISHED_RETENTION: Duration = Duration::from_secs(30 * 60);
/// At most this many finished jobs are kept, the newest: a client asking
/// again and again for a repository already here adds one each time.
const MAX_FINISHED: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneJobStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

/// How a successful job got its project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneOutcome {
    /// A project here already had this remote: nothing was cloned.
    AlreadyPresent,
    /// The clone folder already held this repository: it was registered.
    RegisteredExisting,
    Cloned,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CloneJob {
    pub job_id: String,
    /// The remote as given, without credentials, query or fragment
    /// (`remote_url::public_url`).
    pub remote_url: String,
    /// Its normalized identity (`host/owner/repo`).
    pub identity: String,
    /// Where the repository is (or goes) on this machine.
    pub destination: String,
    pub status: CloneJobStatus,
    pub progress: CloneProgress,
    pub outcome: Option<CloneOutcome>,
    pub project: Option<Project>,
    pub error: Option<CloneError>,
}

impl CloneJob {
    /// The clone command to paste in a terminal.
    pub(super) fn command(&self) -> String {
        run::display_command(&self.remote_url, &self.destination)
    }
}

struct Entry {
    job: CloneJob,
    /// `RemoteIdentity::lookup_key`: equal for two spellings of one repository.
    key: String,
    cancel: CancellationToken,
    finished_at: Option<Instant>,
}

#[derive(Clone)]
pub struct CloneJobRegistry {
    inner: Arc<DashMap<String, Entry>>,
    /// Makes "is this repository already being cloned?" and the insert one
    /// step, so two requests never both clone it. True once shutdown began:
    /// no claim is granted after it.
    claims: Arc<Mutex<bool>>,
    /// How many claims are still held (`Claim::active`), for shutdown to wait on.
    tasks: Arc<watch::Sender<usize>>,
}

impl Default for CloneJobRegistry {
    fn default() -> Self {
        Self {
            inner: Arc::default(),
            claims: Arc::default(),
            tasks: Arc::new(watch::Sender::new(0)),
        }
    }
}

/// A granted claim: the token the job's work watches for cancellation, and
/// the guard shutdown waits on. Hold `active` until the job has ended (its
/// request refused, or its task done), so a request still looking the
/// repository up when the service stops is waited for too.
pub struct Claim {
    pub cancel: CancellationToken,
    pub active: ActiveClone,
}

/// Why a claim was not granted.
#[derive(Debug)]
pub enum Claimed {
    /// A running job already has this repository: join it.
    Running(Box<CloneJob>),
    /// The service is stopping.
    ShuttingDown,
}

/// Counts one held claim until dropped.
pub struct ActiveClone {
    tasks: Arc<watch::Sender<usize>>,
}

impl Drop for ActiveClone {
    fn drop(&mut self) {
        self.tasks
            .send_modify(|count| *count = count.saturating_sub(1));
    }
}

impl CloneJobRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register `job` for the repository with lookup key `key` unless a
    /// running job already has it (returned for the caller to join) or the
    /// service is stopping.
    pub fn claim(&self, job: CloneJob, key: &str) -> Result<Claim, Claimed> {
        let closed = self.claims.lock().unwrap_or_else(|e| e.into_inner());
        if *closed {
            return Err(Claimed::ShuttingDown);
        }
        if let Some(running) = self.running_for(key) {
            return Err(Claimed::Running(Box::new(running)));
        }
        self.prune();
        let cancel = CancellationToken::new();
        let finished_at = (job.status != CloneJobStatus::Running).then(Instant::now);
        self.inner.insert(
            job.job_id.clone(),
            Entry {
                job,
                key: key.to_string(),
                cancel: cancel.clone(),
                finished_at,
            },
        );
        Ok(Claim {
            cancel,
            active: self.active(),
        })
    }

    pub fn get(&self, job_id: &str) -> Option<CloneJob> {
        self.inner.get(job_id).map(|entry| entry.job.clone())
    }

    fn running_for(&self, key: &str) -> Option<CloneJob> {
        self.inner
            .iter()
            .find(|entry| entry.job.status == CloneJobStatus::Running && entry.key == key)
            .map(|entry| entry.job.clone())
    }

    pub fn update(&self, job_id: &str, change: impl FnOnce(&mut CloneJob)) {
        if let Some(mut entry) = self.inner.get_mut(job_id) {
            change(&mut entry.job);
            if entry.job.status != CloneJobStatus::Running && entry.finished_at.is_none() {
                entry.finished_at = Some(Instant::now());
            }
        }
    }

    /// Ask the job to stop. `None` for an unknown job; otherwise the job as
    /// it stands (a finished job is left as it is).
    pub fn cancel(&self, job_id: &str) -> Option<CloneJob> {
        let entry = self.inner.get(job_id)?;
        if entry.job.status == CloneJobStatus::Running {
            entry.cancel.cancel();
        }
        Some(entry.job.clone())
    }

    fn active(&self) -> ActiveClone {
        self.tasks.send_modify(|count| *count += 1);
        ActiveClone {
            tasks: self.tasks.clone(),
        }
    }

    /// Refuse new claims, cancel every running clone and wait, up to
    /// `grace`, for every claim to end: git stopped and staging folders
    /// removed. Returns whether they all did.
    pub async fn shutdown(&self, grace: Duration) -> bool {
        {
            let mut closed = self.claims.lock().unwrap_or_else(|e| e.into_inner());
            *closed = true;
            for entry in self.inner.iter() {
                entry.cancel.cancel();
            }
        }
        let mut tasks = self.tasks.subscribe();
        tokio::time::timeout(grace, tasks.wait_for(|count| *count == 0))
            .await
            .is_ok_and(|waited| waited.is_ok())
    }

    fn prune(&self) {
        self.inner.retain(|_, entry| {
            entry
                .finished_at
                .is_none_or(|at| at.elapsed() < FINISHED_RETENTION)
        });
        let mut finished: Vec<(Instant, String)> = self
            .inner
            .iter()
            .filter_map(|entry| entry.finished_at.map(|at| (at, entry.key().clone())))
            .collect();
        if finished.len() > MAX_FINISHED {
            finished.sort_unstable();
            for (_, job_id) in &finished[..finished.len() - MAX_FINISHED] {
                self.inner.remove(job_id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::projects::clone::progress::CloneProgress;
    use crate::domain::projects::remote_identity::normalize;

    fn job(id: &str, identity: &str) -> CloneJob {
        CloneJob {
            job_id: id.into(),
            remote_url: format!("https://{identity}"),
            identity: identity.into(),
            destination: "/d".into(),
            status: CloneJobStatus::Running,
            progress: CloneProgress::starting(),
            outcome: None,
            project: None,
            error: None,
        }
    }

    #[test]
    fn a_repository_is_claimed_once_until_its_job_finishes() {
        let registry = CloneJobRegistry::new();
        let claim = |id: &str, url: &str| {
            let key = normalize(url).unwrap().lookup_key();
            registry.claim(job(id, url), &key).map(|_| ())
        };
        claim("a", "github.com/o/r").unwrap();
        let key = normalize("github.com/O/R").unwrap().lookup_key();
        let Err(Claimed::Running(joined)) = registry.claim(job("b", "github.com/O/R"), &key) else {
            panic!("a second claim joins the running job");
        };
        assert_eq!(joined.job_id, "a");
        assert!(registry.get("b").is_none());
        claim("c", "github.com/o/other").unwrap();
        // Off the big forges, case and port tell repositories apart.
        claim("e", "git.corp/o/r").unwrap();
        claim("f", "git.corp/O/R").unwrap();
        claim("g", "https://git.corp:8443/o/r").unwrap();

        registry.update("a", |job| job.status = CloneJobStatus::Succeeded);
        assert_eq!(registry.get("a").unwrap().status, CloneJobStatus::Succeeded);
        claim("d", "github.com/o/r").unwrap();
    }

    #[test]
    fn cancel_signals_only_running_jobs() {
        let registry = CloneJobRegistry::new();
        let token = registry
            .claim(job("a", "h/o/r"), "h/o/r")
            .ok()
            .unwrap()
            .cancel;
        assert!(registry.cancel("missing").is_none());
        registry.cancel("a").unwrap();
        assert!(token.is_cancelled());

        let done = registry
            .claim(job("b", "h/o/s"), "h/o/s")
            .ok()
            .unwrap()
            .cancel;
        registry.update("b", |job| job.status = CloneJobStatus::Failed);
        registry.cancel("b").unwrap();
        assert!(!done.is_cancelled());
    }

    #[tokio::test]
    async fn shutdown_cancels_running_jobs_and_waits_for_their_tasks() {
        let registry = CloneJobRegistry::new();
        let claim = registry.claim(job("a", "h/o/r"), "h/o/r").ok().unwrap();
        let task = tokio::spawn(async move {
            claim.cancel.cancelled().await;
            drop(claim.active);
        });
        assert!(registry.shutdown(Duration::from_secs(5)).await);
        task.await.unwrap();

        let _stuck = registry.active();
        assert!(!registry.shutdown(Duration::from_millis(50)).await);
    }

    #[tokio::test]
    async fn a_claim_still_held_is_waited_for_and_none_is_granted_after_shutdown() {
        let registry = CloneJobRegistry::new();
        // A request still looking the repository up: no task spawned yet.
        let looking_up = registry.claim(job("a", "h/o/r"), "h/o/r").ok().unwrap();
        assert!(!registry.shutdown(Duration::from_millis(50)).await);
        assert!(looking_up.cancel.is_cancelled());
        assert!(matches!(
            registry.claim(job("b", "h/o/s"), "h/o/s"),
            Err(Claimed::ShuttingDown)
        ));
        drop(looking_up);
        assert!(registry.shutdown(Duration::from_millis(50)).await);
    }

    #[test]
    fn only_the_newest_finished_jobs_are_kept() {
        let registry = CloneJobRegistry::new();
        for n in 0..MAX_FINISHED + 5 {
            let id = n.to_string();
            assert!(registry.claim(job(&id, &format!("h/o/{n}")), &id).is_ok());
            registry.update(&id, |job| job.status = CloneJobStatus::Succeeded);
        }
        assert!(registry
            .claim(job("running", "h/o/running"), "running")
            .is_ok());
        assert!(registry.get("0").is_none());
        assert!(registry.get(&(MAX_FINISHED + 4).to_string()).is_some());
        assert!(registry.get("running").is_some());
        assert_eq!(registry.inner.len(), MAX_FINISHED + 1);
    }
}
