//! Clone on demand: make a repository a local project from its remote URL
//! (`POST /api/projects/clone`).
//!
//! A project here with the same identity is returned as is. Otherwise the
//! repository goes to `<projects_dir>/<RemoteIdentity::destination_key>`: an
//! existing clone of it there is registered, an empty or missing folder is
//! cloned into, anything else is a `destination_conflict`. The clone runs as a
//! job (`jobs`) so the request returns at once; the project is then registered
//! like `POST /api/projects` and given the requested settings exactly.
//!
//! Other machines of the mesh call this endpoint, so the request is hostile
//! input: git clones into a staging folder the job creates for itself under
//! the clones root and moves it into place with one rename that never
//! replaces anything, without following any link (`place`); credentials never
//! reach the stored origin, the job or the logs (`remote_url`, `redact`); git
//! may only use network transports, and local sources are refused to a
//! caller that came through the remote listener.

mod destination;
pub mod error;
mod error_text;
pub mod jobs;
mod place;
pub mod progress;
mod redact;
pub mod routes;
mod run;
mod work;

pub(crate) use self::run::batch_ssh_command;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde::Deserialize;
use sqlx::SqlitePool;
use utoipa::ToSchema;

use self::destination::{Destination, DestinationPlan};
use self::error::CloneError;
use self::jobs::{
    ActiveClone, Claim, Claimed, CloneJob, CloneJobRegistry, CloneJobStatus, CloneOutcome,
};
use self::progress::CloneProgress;
use self::redact::redact;
use self::work::{CloneSource, CloneWork, Failure};
use super::host::ProjectsHost;
use super::models::Project;
use super::origin::{self, OriginRefresher};
use super::portable_settings::{self, PortableProjectSettings};
use super::remote_identity::{self, ParsedRemote, RemoteIdentity, RemoteTransport};
use super::remote_url::{self, SplitRemote};
use crate::error::AppError;
use crate::shared::app_paths;

/// Staging folders older than this, found at startup, were left by a service
/// that stopped mid-clone.
const STALE_STAGING_AGE: Duration = Duration::from_secs(2 * 24 * 60 * 60);

#[derive(Debug, Deserialize, ToSchema)]
pub struct CloneProjectRequest {
    /// Any remote URL git accepts (SSH, scp-like, HTTPS, git://; a local path
    /// only from this machine).
    pub remote_url: String,
    /// Settings to give the new project, exactly (as
    /// `GET /api/projects/{id}/portable-settings` returns them); omitted
    /// leaves every setting at its default. A request that joins a clone
    /// already running for the repository gets that clone's settings.
    #[serde(default)]
    pub settings: Option<PortableProjectSettings>,
}

/// Who asks, as each listener's router says: this machine (loopback), or another one through the remote
/// listener, which may not read this machine's disk through a local source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloneCaller {
    Local,
    Remote,
}

/// What clone requests need from the service.
#[derive(Clone, Copy)]
pub struct CloneContext<'a> {
    pub pool: &'a SqlitePool,
    pub jobs: &'a CloneJobRegistry,
    pub origins: &'a OriginRefresher,
    pub host: &'a Arc<dyn ProjectsHost>,
    pub caller: CloneCaller,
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

/// Remove the staging folders a service stopped mid-clone left behind.
pub async fn sweep_stale_staging() -> Result<usize, AppError> {
    let projects_dir = app_paths::projects_dir().map_err(AppError::internal)?;
    if !projects_dir.join(place::STAGING_AREA).exists() {
        return Ok(0);
    }
    destination::blocking(move || {
        let root = place::Folder::open_root(&projects_dir)?;
        place::sweep_staging(&root, STALE_STAGING_AGE)
    })
    .await?
    .map_err(|error| AppError::internal(format!("cannot sweep clone staging folders: {error:?}")))
}

async fn start_under(
    context: CloneContext<'_>,
    request: CloneProjectRequest,
    projects_dir: &Path,
) -> Result<CloneJob, AppError> {
    let remote = remote_identity::parse(&request.remote_url)
        .map_err(|error| AppError::BadRequest(format!("invalid remote URL: {error}")))?;
    let source = clone_source(&request.remote_url, &remote, context.caller)?;
    if let Some(settings) = &request.settings {
        portable_settings::validate(&settings.settings)?;
    }
    let names = destination::name_candidates(&remote.identity)?;
    let destination = Destination::new(projects_dir, &remote.identity)?;
    let job = new_job(&source.public_url, &remote.identity, &destination.path);
    // Claimed before anything is awaited: a second request for the
    // repository joins this job instead of cloning into the same folder.
    let Claim { cancel, active } = match context
        .jobs
        .claim(job.clone(), &remote.identity.lookup_key())
    {
        Ok(claim) => claim,
        Err(Claimed::Running(running)) => return Ok(*running),
        Err(Claimed::ShuttingDown) => {
            return Err(AppError::Coded {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "CLONE_SERVICE_STOPPING",
                message: "this machine's Cadencr is stopping; clone again once it is back".into(),
            })
        }
    };
    let claim = ClaimGuard {
        jobs: context.jobs,
        job_id: &job.job_id,
        host: remote.identity.host(),
        armed: true,
    };
    // Shutdown cancels a request still looking up: the work then starts
    // nothing and ends the job cancelled.
    let prepared = tokio::select! {
        biased;
        () = cancel.cancelled() => Ok(Prepared::Work(DestinationPlan::Clone)),
        prepared = prepare(context, &remote, &destination, &job) => prepared,
    };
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
    spawn_watched(
        active,
        CloneWork {
            pool: context.pool.clone(),
            host: context.host.clone(),
            registry: context.jobs.clone(),
            job_id: job.job_id.clone(),
            source,
            remote,
            destination,
            plan,
            names,
            settings: request.settings,
            cancel,
        },
    );
    Ok(job)
}

/// The URL git gets, its credentials apart, and the transports it may use:
/// the network ones, plain `http` only when asked for, `file` only for a
/// local source asked for from this machine.
fn clone_source(
    url: &str,
    remote: &ParsedRemote,
    caller: CloneCaller,
) -> Result<CloneSource, AppError> {
    if remote.transport == RemoteTransport::Local && caller == CloneCaller::Remote {
        return Err(AppError::Coded {
            status: StatusCode::FORBIDDEN,
            code: "CLONE_LOCAL_SOURCE_FORBIDDEN",
            message: "a machine connected remotely cannot clone from this machine's disk".into(),
        });
    }
    let SplitRemote { public_url, auth } = remote_url::split_credentials(url);
    let unsafe_auth = auth.as_ref().is_some_and(|auth| {
        auth.secrets()
            .iter()
            .any(|secret| secret.chars().any(char::is_control))
    });
    if unsafe_auth {
        return Err(AppError::BadRequest(
            "the credentials in the remote URL contain control characters".into(),
        ));
    }
    let mut protocols = vec!["https", "ssh", "git"];
    if public_url
        .get(..7)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("http://"))
    {
        protocols.push("http");
    }
    if remote.transport == RemoteTransport::Local {
        protocols.push("file");
    }
    Ok(CloneSource {
        public_url,
        auth,
        protocols: protocols.join(":"),
    })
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
                CloneError::service(self.host, &redact(&error.to_string(), &[]), String::new()),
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
            let command = job.command();
            job.status = CloneJobStatus::Failed;
            job.error = Some(CloneError::service(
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
    destination: &Destination,
    job: &CloneJob,
) -> Result<Prepared, Failure> {
    match origin::find_by_origin(context.pool, context.origins, &remote.identity).await {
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
        .map_err(|error| {
            let output = error.raw_output.clone();
            Failure::Clone(error.with_output(output, job.command()))
        })?;
    Ok(Prepared::Work(plan))
}

/// Run `work`; a task that panics still ends its job, or the repository
/// would stay "being cloned" until the service restarts. The claim's guard
/// is held until then, for shutdown to wait on.
fn spawn_watched(active: ActiveClone, work: CloneWork) {
    let registry = work.registry.clone();
    let job_id = work.job_id.clone();
    let host = work.remote.identity.host().to_string();
    let secrets = work.source.secrets();
    let task = tokio::spawn(work.run());
    tokio::spawn(async move {
        if let Err(error) = task.await {
            registry.update(&job_id, |job| {
                let command = job.command();
                job.status = CloneJobStatus::Failed;
                let problem = redact(&error.to_string(), &secrets);
                job.error = Some(CloneError::service(&host, &problem, command));
            });
        }
        drop(active);
    });
}

fn new_job(public_url: &str, identity: &RemoteIdentity, destination: &Path) -> CloneJob {
    CloneJob {
        job_id: uuid::Uuid::new_v4().to_string(),
        remote_url: public_url.to_string(),
        identity: identity.to_string(),
        destination: destination.to_string_lossy().into_owned(),
        status: CloneJobStatus::Running,
        progress: CloneProgress::starting(),
        outcome: None,
        project: None,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    use super::error::{CloneErrorCode, CloneErrorDetail};
    use super::place::STAGING_AREA;
    use super::*;
    use crate::domain::projects::host::test_support::QuietHost;
    use crate::domain::projects::test_git::{bare_repository, git};
    use crate::shared::test_query_plan::migrated_pool;

    struct Fixture {
        pool: SqlitePool,
        jobs: CloneJobRegistry,
        origins: OriginRefresher,
        host: Arc<dyn ProjectsHost>,
        root: tempfile::TempDir,
    }

    impl Fixture {
        async fn new() -> Self {
            Self {
                pool: migrated_pool().await,
                jobs: CloneJobRegistry::new(),
                origins: OriginRefresher::new(),
                host: Arc::new(QuietHost),
                root: tempfile::tempdir().unwrap(),
            }
        }

        fn context(&self, caller: CloneCaller) -> CloneContext<'_> {
            CloneContext {
                pool: &self.pool,
                jobs: &self.jobs,
                origins: &self.origins,
                host: &self.host,
                caller,
            }
        }

        fn projects_dir(&self) -> PathBuf {
            self.root.path().join("projects")
        }

        /// A bare repository with one commit at `<root>/<dir>/<name>.git`;
        /// returns its `file://` URL.
        fn repository_in(&self, dir: &str, name: &str) -> String {
            let parent = self.root.path().join(dir);
            std::fs::create_dir_all(&parent).unwrap();
            format!("file://{}", bare_repository(&parent, name).display())
        }

        fn repository(&self, name: &str) -> String {
            self.repository_in("repos", name)
        }

        fn destination(&self, url: &str) -> PathBuf {
            let identity = remote_identity::normalize(url).unwrap();
            Destination::new(&self.projects_dir(), &identity)
                .unwrap()
                .path
        }

        /// Nothing left in the staging area.
        fn staging_is_empty(&self) -> bool {
            let area = self.projects_dir().join(STAGING_AREA);
            !area.exists() || std::fs::read_dir(area).unwrap().count() == 0
        }

        async fn start(
            &self,
            url: &str,
            settings: Option<&[(&str, &str)]>,
        ) -> Result<CloneJob, AppError> {
            self.start_as(CloneCaller::Local, url, settings).await
        }

        async fn start_as(
            &self,
            caller: CloneCaller,
            url: &str,
            settings: Option<&[(&str, &str)]>,
        ) -> Result<CloneJob, AppError> {
            start_under(
                self.context(caller),
                request(url, settings),
                &self.projects_dir(),
            )
            .await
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
            settings: settings.map(portable),
        }
    }

    fn portable(entries: &[(&str, &str)]) -> PortableProjectSettings {
        PortableProjectSettings {
            settings: entries
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<BTreeMap<_, _>>(),
            excluded: Vec::new(),
        }
    }

    fn coded(result: &Result<CloneJob, AppError>) -> Option<&'static str> {
        match result {
            Err(AppError::WithPublicDetails { error, .. }) => match **error {
                AppError::Coded { code, .. } => Some(code),
                _ => None,
            },
            Err(AppError::Coded { code, .. }) => Some(code),
            _ => None,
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
        assert!(fx.staging_is_empty());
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
    async fn concurrent_clones_of_namesakes_never_share_a_settings_file() {
        let fx = Fixture::new().await;
        let (a, b) = (fx.repository_in("a", "tool"), fx.repository_in("b", "Tool"));
        let (a, b) = tokio::join!(fx.start(&a, None), fx.start(&b, None));
        let (a, b) = tokio::join!(fx.finished(a.unwrap()), fx.finished(b.unwrap()));
        let names = [a, b].map(|job| {
            let project = job.project.unwrap_or_else(|| panic!("{:?}", job.error));
            crate::domain::settings_store::paths::settings_file_key(&project.name)
        });
        assert_ne!(names[0], names[1]);
    }

    #[tokio::test]
    async fn clones_into_an_empty_folder_and_never_touches_a_neighbour() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let destination = fx.destination(&url);
        std::fs::create_dir_all(&destination).unwrap();
        // What the old staging name was: a folder of the user's, kept.
        let neighbour = destination.with_file_name(".tool.cadencr-clone");
        std::fs::create_dir_all(neighbour.join(".git")).unwrap();
        let job = fx.finished(fx.start(&url, None).await.unwrap()).await;
        assert_eq!(job.outcome, Some(CloneOutcome::Cloned), "{:?}", job.error);
        assert!(destination.join("README.md").is_file());
        assert!(neighbour.join(".git").is_dir());
        assert!(fx.staging_is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_on_the_way_refuses_the_clone_and_writes_nothing_beyond_it() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(fx.projects_dir()).unwrap();
        std::os::unix::fs::symlink(outside.path(), fx.projects_dir().join("local")).unwrap();
        let refused = fx.start(&url, None).await;
        assert_eq!(coded(&refused), Some("CLONE_DESTINATION_CONFLICT"));
        let Err(AppError::WithPublicDetails { details, .. }) = refused else {
            panic!("expected details");
        };
        assert_eq!(details["detail"], "unsafe_path");
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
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
        assert_eq!(coded(&refused), Some("CLONE_DESTINATION_CONFLICT"));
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

    #[tokio::test]
    async fn settings_that_cannot_be_applied_leave_no_project_to_find() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let destination = fx.destination(&url);
        std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
        git(
            destination.parent().unwrap(),
            &["clone", "-q", &url, destination.to_str().unwrap()],
        );
        let remote = remote_identity::parse(&url).unwrap();
        let work = CloneWork {
            pool: fx.pool.clone(),
            host: fx.host.clone(),
            registry: fx.jobs.clone(),
            job_id: "j".into(),
            source: clone_source(&url, &remote, CloneCaller::Local).unwrap(),
            destination: Destination::new(&fx.projects_dir(), &remote.identity).unwrap(),
            names: destination::name_candidates(&remote.identity).unwrap(),
            remote,
            plan: DestinationPlan::Register,
            // Valid when the request came, refused when applied.
            settings: Some(portable(&[("default_worktree_mode", "bogus")])),
            cancel: tokio_util::sync::CancellationToken::new(),
        };
        assert!(work.register().await.is_err());
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects")
            .fetch_one(&fx.pool)
            .await
            .unwrap();
        assert_eq!(rows, 0, "no half-registered project");

        let settings: &[(&str, &str)] = &[("branch_prefix", "team/")];
        let job = fx
            .finished(fx.start(&url, Some(settings)).await.unwrap())
            .await;
        assert_eq!(
            job.outcome,
            Some(CloneOutcome::RegisteredExisting),
            "{:?}",
            job.error
        );
        let exported = portable_settings::export(&fx.pool, job.project.unwrap().id)
            .await
            .unwrap();
        assert_eq!(
            exported.settings.get("branch_prefix").map(String::as_str),
            Some("team/")
        );
    }

    #[tokio::test]
    async fn a_job_cancelled_before_its_work_starts_starts_nothing() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let remote = remote_identity::parse(&url).unwrap();
        let destination = Destination::new(&fx.projects_dir(), &remote.identity).unwrap();
        let job = new_job(&url, &remote.identity, &destination.path);
        let claim = fx.jobs.claim(job.clone(), "k").unwrap();
        // What shutdown does to a request still looking the repository up.
        claim.cancel.cancel();
        CloneWork {
            pool: fx.pool.clone(),
            host: fx.host.clone(),
            registry: fx.jobs.clone(),
            job_id: job.job_id.clone(),
            source: clone_source(&url, &remote, CloneCaller::Local).unwrap(),
            destination,
            names: destination::name_candidates(&remote.identity).unwrap(),
            remote,
            plan: DestinationPlan::Clone,
            settings: None,
            cancel: claim.cancel,
        }
        .run()
        .await;
        assert_eq!(
            fx.jobs.get(&job.job_id).unwrap().status,
            CloneJobStatus::Cancelled
        );
        assert!(
            !fx.projects_dir().join(place::STAGING_AREA).exists(),
            "no staging folder"
        );
        assert!(!fx.destination(&url).exists());
    }

    #[tokio::test]
    async fn a_remote_caller_cannot_clone_from_this_machines_disk() {
        let fx = Fixture::new().await;
        let url = fx.repository("tool");
        let path = url.trim_start_matches("file://").to_string();
        for source in [url.as_str(), path.as_str()] {
            let refused = fx.start_as(CloneCaller::Remote, source, None).await;
            assert_eq!(
                coded(&refused),
                Some("CLONE_LOCAL_SOURCE_FORBIDDEN"),
                "{source}"
            );
        }
        assert!(fx.start_as(CloneCaller::Local, &url, None).await.is_ok());
    }

    #[tokio::test]
    async fn credentials_never_leave_in_the_job() {
        let fx = Fixture::new().await;
        // Port 9 (discard) refuses at once: the clone fails fast.
        let url = "https://me:s3cr3t-tok@127.0.0.1:9/o/r.git?private_token=p4ss-word#frag";
        let job = fx.finished(fx.start(url, None).await.unwrap()).await;
        assert_eq!(job.status, CloneJobStatus::Failed);
        assert_eq!(job.remote_url, "https://127.0.0.1:9/o/r.git");
        let text = serde_json::to_string(&job).unwrap();
        for secret in ["s3cr3t-tok", "p4ss-word", "me:", "frag"] {
            assert!(!text.contains(secret), "{secret} leaked: {text}");
        }
        assert!(text.contains("127.0.0.1:9"), "the identity keeps its port");
    }

    #[test]
    fn a_claim_its_request_drops_or_refuses_ends_failed() {
        let jobs = CloneJobRegistry::new();
        let identity = |text: &str| remote_identity::parse_identity(text).unwrap();
        let dropped = new_job("https://h/o/a", &identity("h/o/a"), Path::new("/d/a"));
        jobs.claim(dropped.clone(), "h/o/a").unwrap();
        drop(ClaimGuard {
            jobs: &jobs,
            job_id: &dropped.job_id,
            host: "h",
            armed: true,
        });
        let ended = jobs.get(&dropped.job_id).unwrap();
        assert_eq!(ended.status, CloneJobStatus::Failed);
        assert!(ended.error.unwrap().raw_output.contains("cancelled"));
        jobs.claim(
            new_job("https://h/o/a", &identity("h/o/a"), Path::new("/d/a")),
            "h/o/a",
        )
        .expect("an ended claim is not joined");

        let refused = new_job("https://h/o/b", &identity("h/o/b"), Path::new("/d/b"));
        jobs.claim(refused.clone(), "h/o/b").unwrap();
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
        assert!(fx.staging_is_empty());
        assert!(matches!(
            fx.start("not a url", None).await,
            Err(AppError::BadRequest(_))
        ));
    }
}
