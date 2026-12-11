//! In-memory clone jobs. A clone runs in its own task, which updates its
//! entry; clients poll `GET /api/projects/clone-jobs/{job_id}` (a remote
//! machine's client included) and cancel through `DELETE`. Jobs are not
//! persisted: a restart drops them and the user starts the clone again.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use serde::Serialize;
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;

use super::error::CloneError;
use super::progress::CloneProgress;
use crate::domain::projects::models::Project;

/// Finished jobs stay readable this long, for a client that polls late.
const FINISHED_RETENTION: Duration = Duration::from_secs(30 * 60);
/// At most this many finished jobs are kept, the newest: a client asking
/// again and again for a repository already here adds one each time.
const MAX_FINISHED: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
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
    /// The remote as given, credentials removed (`redact_credentials`).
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

struct Entry {
    job: CloneJob,
    cancel: CancellationToken,
    finished_at: Option<Instant>,
}

#[derive(Clone, Default)]
pub struct CloneJobRegistry {
    inner: Arc<DashMap<String, Entry>>,
    /// Makes "is this repository already being cloned?" and the insert one
    /// step, so two requests never both clone it.
    claims: Arc<Mutex<()>>,
}

impl CloneJobRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register `job` unless a running job already has its repository:
    /// returns the token `job`'s task watches for cancellation, or that
    /// running job for the caller to join. Identities compare ignoring case:
    /// the big hosts treat paths that way, and so does a default macOS disk,
    /// where both would land in one folder.
    pub fn claim(&self, job: CloneJob) -> Result<CancellationToken, Box<CloneJob>> {
        let _claim = self.claims.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(running) = self.running_for(&job.identity) {
            return Err(Box::new(running));
        }
        self.prune();
        let cancel = CancellationToken::new();
        let finished_at = (job.status != CloneJobStatus::Running).then(Instant::now);
        self.inner.insert(
            job.job_id.clone(),
            Entry {
                job,
                cancel: cancel.clone(),
                finished_at,
            },
        );
        Ok(cancel)
    }

    pub fn get(&self, job_id: &str) -> Option<CloneJob> {
        self.inner.get(job_id).map(|entry| entry.job.clone())
    }

    fn running_for(&self, identity: &str) -> Option<CloneJob> {
        self.inner
            .iter()
            .find(|entry| {
                entry.job.status == CloneJobStatus::Running
                    && entry.job.identity.eq_ignore_ascii_case(identity)
            })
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
        registry.claim(job("a", "github.com/o/r")).unwrap();
        let joined = registry.claim(job("b", "github.com/O/R")).unwrap_err();
        assert_eq!(joined.job_id, "a");
        assert!(registry.get("b").is_none());
        registry.claim(job("c", "github.com/o/other")).unwrap();

        registry.update("a", |job| job.status = CloneJobStatus::Succeeded);
        assert_eq!(registry.get("a").unwrap().status, CloneJobStatus::Succeeded);
        registry.claim(job("d", "github.com/o/r")).unwrap();
    }

    #[test]
    fn cancel_signals_only_running_jobs() {
        let registry = CloneJobRegistry::new();
        let token = registry.claim(job("a", "h/o/r")).unwrap();
        assert!(registry.cancel("missing").is_none());
        registry.cancel("a").unwrap();
        assert!(token.is_cancelled());

        let done = registry.claim(job("b", "h/o/s")).unwrap();
        registry.update("b", |job| job.status = CloneJobStatus::Failed);
        registry.cancel("b").unwrap();
        assert!(!done.is_cancelled());
    }

    #[test]
    fn only_the_newest_finished_jobs_are_kept() {
        let registry = CloneJobRegistry::new();
        for n in 0..MAX_FINISHED + 5 {
            let id = n.to_string();
            registry.claim(job(&id, &format!("h/o/{n}"))).unwrap();
            registry.update(&id, |job| job.status = CloneJobStatus::Succeeded);
        }
        registry.claim(job("running", "h/o/running")).unwrap();
        assert!(registry.get("0").is_none());
        assert!(registry.get(&(MAX_FINISHED + 4).to_string()).is_some());
        assert!(registry.get("running").is_some());
        assert_eq!(registry.inner.len(), MAX_FINISHED + 1);
    }
}
