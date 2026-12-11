//! Clone on demand: make a repository a local project from its remote URL
//! (`POST /api/projects/clone`).
//!
//! A project here with the same identity is returned as is. Otherwise the
//! repository goes to `app_paths::project_clone_dir(identity)`: an existing
//! clone of it there is registered, an empty or missing folder is cloned
//! into, anything else is a `destination_conflict`. The clone runs as a job
//! (`jobs`) so the request returns at once; the project is then registered
//! like `POST /api/projects` and given the requested settings exactly.
//!
//! Git clones into a staging folder beside the destination, renamed into
//! place only once the clone is complete: a clone cut short (a crash, a quit)
//! never leaves a half repository where the next request would register it.

mod destination;
pub mod error;
mod error_text;
pub mod jobs;
pub mod progress;
pub mod routes;
mod run;
mod work;

use std::path::Path;

use serde::Deserialize;
use sqlx::SqlitePool;
use utoipa::ToSchema;

use self::destination::DestinationPlan;
use self::error::{CloneError, CloneErrorCode};
use self::jobs::{CloneJob, CloneJobRegistry, CloneJobStatus, CloneOutcome};
use self::progress::CloneProgress;
use self::work::{CloneWork, Failure};
use super::models::Project;
use super::origin::{self, OriginRefresher};
use super::portable_settings::{self, PortableProjectSettings};
use super::remote_identity::{self, ParsedRemote};
use crate::error::AppError;
use crate::shared::app_paths;

#[derive(Debug, Deserialize, ToSchema)]
pub struct CloneProjectRequest {
    /// Any remote URL git accepts (SSH, scp-like, HTTPS, git://, local path).
    pub remote_url: String,
    /// Settings to give the new project, exactly (as
    /// `GET /api/projects/{id}/portable-settings` returns them); omitted
    /// leaves every setting at its default. A request that joins a clone
    /// already running for the repository gets that clone's settings.
    #[serde(default)]
    pub settings: Option<PortableProjectSettings>,
}

/// What clone requests need from the service.
#[derive(Clone, Copy)]
pub struct CloneContext<'a> {
    pub pool: &'a SqlitePool,
    pub jobs: &'a CloneJobRegistry,
    pub origins: &'a OriginRefresher,
}

/// Start the clone; returns its job (already finished when the project was
/// here). Malformed input is a 400, a taken clone folder a typed 409.
pub async fn start(
    context: CloneContext<'_>,
    request: CloneProjectRequest,
) -> Result<CloneJob, AppError> {
    let projects_dir = app_paths::projects_dir().map_err(AppError::internal)?;
    start_under(context, request, &projects_dir).await
}

async fn start_under(
    context: CloneContext<'_>,
    request: CloneProjectRequest,
    projects_dir: &Path,
) -> Result<CloneJob, AppError> {
    let remote = remote_identity::parse(&request.remote_url)
        .map_err(|error| AppError::BadRequest(format!("invalid remote URL: {error}")))?;
    if let Some(settings) = &request.settings {
        portable_settings::validate(&settings.settings)?;
    }
    let identity = remote.identity.to_string();
    let destination =
        app_paths::clone_dir_under(projects_dir, &identity).map_err(AppError::internal)?;
    let job = new_job(&request.remote_url, &identity, &destination);
    // Claimed before anything is awaited: a second request for the
    // repository joins this job instead of cloning into the same folder.
    let cancel = match context.jobs.claim(job.clone()) {
        Ok(cancel) => cancel,
        Err(running) => return Ok(*running),
    };
    let claim = ClaimGuard {
        jobs: context.jobs,
        job_id: &job.job_id,
        host: remote.identity.host(),
        armed: true,
    };
    let prepared = prepare(context, &remote, &destination, &job).await;
    let plan = match prepared {
        Ok(Prepared::Work(plan)) => {
            claim.release();
            plan
        }
        Ok(Prepared::Present(project)) => {
            claim.release();
            context.jobs.update(&job.job_id, |job| {
                job.status = CloneJobStatus::Succeeded;
                job.outcome = Some(CloneOutcome::AlreadyPresent);
                job.destination = project.path.clone();
                job.project = Some(project);
            });
            return context
                .jobs
                .get(&job.job_id)
                .ok_or_else(|| AppError::internal("the clone job vanished"));
        }
        Err(failure) => return Err(claim.fail(failure)),
    };
    let work = CloneWork {
        pool: context.pool.clone(),
        registry: context.jobs.clone(),
        job_id: job.job_id.clone(),
        url: request.remote_url,
        remote,
        destination,
        plan,
        settings: request.settings,
        cancel,
    };
    spawn_watched(work);
    Ok(job)
}

enum Prepared {
    Present(Project),
    Work(DestinationPlan),
}

/// Ends a claimed job whose request stops before handing it on. A refused
/// request leaves its error on the job, for a request that joined it; a
/// request dropped mid-lookup (its client went away) fails the job, which
/// would otherwise stay running and be joined until the service restarts.
struct ClaimGuard<'a> {
    jobs: &'a CloneJobRegistry,
    job_id: &'a str,
    host: &'a str,
    armed: bool,
}

impl ClaimGuard<'_> {
    fn release(mut self) {
        self.armed = false;
    }

    /// Record `failure` on the job; returns the error for the request.
    fn fail(mut self, failure: Failure) -> AppError {
        self.armed = false;
        let (job_error, response) = match failure {
            Failure::Clone(error) => (error.clone(), AppError::from(error)),
            Failure::Service(error) => (
                service_error(self.host, &error.to_string(), String::new()),
                error,
            ),
        };
        self.jobs.update(self.job_id, |job| {
            job.status = CloneJobStatus::Failed;
            job.error = Some(job_error);
        });
        response
    }
}

impl Drop for ClaimGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        self.jobs.update(self.job_id, |job| {
            let command = job_command(job);
            job.status = CloneJobStatus::Failed;
            job.error = Some(service_error(
                self.host,
                "the request that started it was cancelled",
                command,
            ));
        });
    }
}

async fn prepare(
    context: CloneContext<'_>,
    remote: &ParsedRemote,
    destination: &Path,
    job: &CloneJob,
) -> Result<Prepared, Failure> {
    let identity = job.identity.as_str();
    match origin::find_by_origin(context.pool, context.origins, identity).await {
        // A project whose folder is gone does not count: clone it again.
        Ok(project) if project.path_missing => {}
        Ok(project) => return Ok(Prepared::Present(project)),
        Err(AppError::Coded {
            code: "PROJECT_ORIGIN_NOT_FOUND",
            ..
        }) => {}
        Err(error) => return Err(Failure::Service(error)),
    }
    let plan = destination::inspect(destination, &remote.identity)
        .await?
        .map_err(|error| Failure::Clone(error.with_output(String::new(), job_command(job))))?;
    Ok(Prepared::Work(plan))
}

/// Run `work`; a task that panics still ends its job, or the repository
/// would stay "being cloned" until the service restarts.
fn spawn_watched(work: CloneWork) {
    let registry = work.registry.clone();
    let job_id = work.job_id.clone();
    let host = work.remote.identity.host().to_string();
    let task = tokio::spawn(work.run());
    tokio::spawn(async move {
        if let Err(error) = task.await {
            registry.update(&job_id, |job| {
                let command = job_command(job);
                job.status = CloneJobStatus::Failed;
                job.error = Some(service_error(&host, &error.to_string(), command));
            });
        }
    });
}

fn new_job(url: &str, identity: &str, destination: &Path) -> CloneJob {
    CloneJob {
        job_id: uuid::Uuid::new_v4().to_string(),
        remote_url: remote_identity::redact_credentials(url),
        identity: identity.to_string(),
        destination: destination.to_string_lossy().into_owned(),
        status: CloneJobStatus::Running,
        progress: CloneProgress::starting(),
        outcome: None,
        project: None,
        error: None,
    }
}

fn job_command(job: &CloneJob) -> String {
    run::display_command(&job.remote_url, &job.destination)
}

fn service_error(host: &str, problem: &str, command: String) -> CloneError {
    let mut error = CloneError::new(CloneErrorCode::Unknown, None, host)
        .with_output(problem.to_string(), command);
    error.message = format!("Cadencr could not finish the clone: {problem}");
    error
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use std::path::PathBuf;

    use super::error::CloneErrorDetail;
    use super::work::staging_dir;
    use crate::domain::projects::test_git::{bare_repository, git};
    use crate::shared::test_query_plan::migrated_pool;

    struct Fixture {
        pool: SqlitePool,
        jobs: CloneJobRegistry,
        origins: OriginRefresher,
        root: tempfile::TempDir,
    }

    impl Fixture {
        async fn new() -> Self {
            Self {
                pool: migrated_pool().await,
                jobs: CloneJobRegistry::new(),
                origins: OriginRefresher::new(),
                root: tempfile::tempdir().unwrap(),
            }
        }

        fn context(&self) -> CloneContext<'_> {
            CloneContext {
                pool: &self.pool,
                jobs: &self.jobs,
                origins: &self.origins,
            }
        }

        fn projects_dir(&self) -> PathBuf {
            self.root.path().join("projects")
        }

        /// A bare repository with one commit; returns its `file://` URL.
        fn repository(&self, name: &str) -> String {
            format!(
                "file://{}",
                bare_repository(self.root.path(), name).display()
            )
        }

        fn destination(&self, url: &str) -> PathBuf {
            let identity = remote_identity::normalize(url).unwrap().to_string();
            app_paths::clone_dir_under(&self.projects_dir(), &identity).unwrap()
        }

        async fn start(
            &self,
            url: &str,
            settings: Option<&[(&str, &str)]>,
        ) -> Result<CloneJob, AppError> {
            start_under(self.context(), request(url, settings), &self.projects_dir()).await
        }

        async fn finished(&self, job: CloneJob) -> CloneJob {
            for _ in 0..600 {
                let job = self.jobs.get(&job.job_id).unwrap();
                if job.status != CloneJobStatus::Running {
                    return job;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            panic!("clone job {} did not finish", job.job_id);
        }
    }

    fn request(url: &str, settings: Option<&[(&str, &str)]>) -> CloneProjectRequest {
        CloneProjectRequest {
            remote_url: url.to_string(),
            settings: settings.map(|entries| PortableProjectSettings {
                settings: entries
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect::<BTreeMap<_, _>>(),
                excluded: Vec::new(),
            }),
        }
    }

    #[tokio::test]
    async fn clones_registers_applies_settings_then_finds_it_again() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let settings: &[(&str, &str)] = &[("branch_prefix", "team/"), ("setup_worktree", "make")];
        let job = fx.start(&url, Some(settings)).await.unwrap();
        let job = fx.finished(job).await;
        assert_eq!(job.status, CloneJobStatus::Succeeded, "{:?}", job.error);
        assert_eq!(job.outcome, Some(CloneOutcome::Cloned));
        let project = job.project.unwrap();
        assert_eq!(project.name, "tool");
        assert_eq!(
            project.origin_identity.as_deref(),
            Some(job.identity.as_str())
        );
        assert!(Path::new(&project.path).join("README.md").is_file());
        let canonical_root = std::fs::canonicalize(fx.projects_dir().join("local")).unwrap();
        assert!(Path::new(&project.path).starts_with(canonical_root));
        assert!(!staging_dir(&fx.destination(&url)).exists());
        let exported = portable_settings::export(&fx.pool, project.id)
            .await
            .unwrap();
        assert_eq!(
            exported.settings.get("branch_prefix").map(String::as_str),
            Some("team/")
        );
        assert_eq!(exported.settings.len(), 2);

        let again = fx.start(&url, None).await.unwrap();
        assert_eq!(again.status, CloneJobStatus::Succeeded);
        assert_eq!(again.outcome, Some(CloneOutcome::AlreadyPresent));
        assert_eq!(again.project.unwrap().id, project.id);
    }

    #[tokio::test]
    async fn concurrent_requests_share_one_clone() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let (first, second) = tokio::join!(fx.start(&url, None), fx.start(&url, None));
        let (first, second) = (first.unwrap(), second.unwrap());
        assert_eq!(first.job_id, second.job_id);
        let job = fx.finished(first).await;
        assert_eq!(job.outcome, Some(CloneOutcome::Cloned), "{:?}", job.error);
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects")
            .fetch_one(&fx.pool)
            .await
            .unwrap();
        assert_eq!(rows, 1);
    }

    #[tokio::test]
    async fn clones_into_an_empty_folder_past_a_stale_staging_folder() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let destination = fx.destination(&url);
        std::fs::create_dir_all(&destination).unwrap();
        let stale = staging_dir(&destination);
        std::fs::create_dir_all(stale.join(".git")).unwrap();
        let job = fx.finished(fx.start(&url, None).await.unwrap()).await;
        assert_eq!(job.outcome, Some(CloneOutcome::Cloned), "{:?}", job.error);
        assert!(destination.join("README.md").is_file());
        assert!(!stale.exists());
    }

    #[tokio::test]
    async fn an_existing_clone_is_registered_and_a_foreign_folder_refused() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let destination = fx.destination(&url);
        std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
        git(
            destination.parent().unwrap(),
            &["clone", "-q", &url, destination.to_str().unwrap()],
        );
        let job = fx.finished(fx.start(&url, None).await.unwrap()).await;
        assert_eq!(
            job.outcome,
            Some(CloneOutcome::RegisteredExisting),
            "{:?}",
            job.error
        );

        let other_url = fx.repository("other");
        let taken = fx.destination(&other_url);
        std::fs::create_dir_all(&taken).unwrap();
        std::fs::write(taken.join("notes.txt"), "mine").unwrap();
        let refused = fx.start(&other_url, None).await;
        assert!(matches!(
            refused,
            Err(AppError::WithPublicDetails { ref error, .. })
                if matches!(**error, AppError::Coded { code: "CLONE_DESTINATION_CONFLICT", .. })
        ));
        assert!(
            taken.join("notes.txt").is_file(),
            "a conflict never touches the folder"
        );
        let retried = fx.start(&url, None).await.unwrap();
        assert_eq!(retried.outcome, Some(CloneOutcome::AlreadyPresent));
        assert!(
            fx.start(&other_url, None).await.is_err(),
            "a refused request leaves no job behind to join"
        );
    }

    #[test]
    fn a_claim_its_request_drops_or_refuses_ends_failed() {
        let jobs = CloneJobRegistry::new();
        let dropped = new_job("https://h/o/a", "h/o/a", Path::new("/d/a"));
        jobs.claim(dropped.clone()).unwrap();
        drop(ClaimGuard {
            jobs: &jobs,
            job_id: &dropped.job_id,
            host: "h",
            armed: true,
        });
        let ended = jobs.get(&dropped.job_id).unwrap();
        assert_eq!(ended.status, CloneJobStatus::Failed);
        assert!(ended.error.unwrap().message.contains("cancelled"));
        jobs.claim(new_job("https://h/o/a", "h/o/a", Path::new("/d/a")))
            .expect("an ended claim is not joined");

        let refused = new_job("https://h/o/b", "h/o/b", Path::new("/d/b"));
        jobs.claim(refused.clone()).unwrap();
        let conflict = CloneError::new(
            CloneErrorCode::DestinationConflict,
            Some(CloneErrorDetail::NotEmpty),
            "h",
        );
        let response = ClaimGuard {
            jobs: &jobs,
            job_id: &refused.job_id,
            host: "h",
            armed: true,
        }
        .fail(Failure::Clone(conflict));
        assert!(matches!(response, AppError::WithPublicDetails { .. }));
        let ended = jobs.get(&refused.job_id).unwrap();
        assert_eq!(ended.status, CloneJobStatus::Failed);
        assert_eq!(
            ended.error.unwrap().code,
            CloneErrorCode::DestinationConflict,
            "a request that joined it sees the conflict"
        );
    }

    #[tokio::test]
    async fn a_failed_clone_is_classified_and_leaves_nothing() {
        let fx = Fixture::new().await;
        let url = format!("file://{}", fx.root.path().join("missing.git").display());
        let job = fx.finished(fx.start(&url, None).await.unwrap()).await;
        assert_eq!(job.status, CloneJobStatus::Failed);
        let error = job.error.unwrap();
        assert_eq!(
            error.code,
            CloneErrorCode::RepositoryNotFoundOrNoAccess,
            "{}",
            error.raw_output
        );
        assert!(error
            .git_command
            .starts_with("git clone --progress -- file://"));
        assert!(!Path::new(&job.destination).exists());
        assert!(!staging_dir(Path::new(&job.destination)).exists());
        assert!(matches!(
            fx.start("not a url", None).await,
            Err(AppError::BadRequest(_))
        ));
    }
}
