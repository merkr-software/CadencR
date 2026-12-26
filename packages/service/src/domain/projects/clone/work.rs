//! The clone itself, in its own task: git into a staging folder of its own,
//! the move into place, then the project registered and given its settings.

use std::collections::BTreeMap;
use std::sync::Arc;

use sqlx::SqlitePool;
use tokio_util::sync::CancellationToken;

use super::destination::{blocking, Destination, DestinationPlan};
use super::error::{self, CloneError, CloneErrorCode, CloneErrorDetail};
use super::jobs::{CloneJobRegistry, CloneJobStatus, CloneOutcome};
use super::place::{self, Folder, PlaceError, Staging};
use super::progress::{CloneProgress, CloneStage};
use super::redact::redact;
use super::run::{self, CloneRun, CloneRunEnd, CloneSpec};
use crate::domain::projects::host::ProjectsHost;
use crate::domain::projects::models::Project;
use crate::domain::projects::portable_settings::{self, PortableProjectSettings};
use crate::domain::projects::remote_identity::ParsedRemote;
use crate::domain::projects::remote_url::RemoteAuth;
use crate::domain::projects::{repository, service};
use crate::error::AppError;

/// How git reaches the repository.
pub(super) struct CloneSource {
    pub(super) public_url: String,
    pub(super) auth: Option<RemoteAuth>,
    /// `GIT_ALLOW_PROTOCOL`.
    pub(super) protocols: String,
}

impl CloneSource {
    pub(super) fn secrets(&self) -> Vec<String> {
        self.auth
            .as_ref()
            .map(RemoteAuth::secrets)
            .unwrap_or_default()
    }
}

pub(super) struct CloneWork {
    pub(super) pool: SqlitePool,
    pub(super) host: Arc<dyn ProjectsHost>,
    pub(super) registry: CloneJobRegistry,
    pub(super) job_id: String,
    pub(super) source: CloneSource,
    pub(super) remote: ParsedRemote,
    pub(super) destination: Destination,
    pub(super) plan: DestinationPlan,
    /// Valid project names, best first (`destination::name_candidates`).
    pub(super) names: Vec<String>,
    pub(super) settings: Option<PortableProjectSettings>,
    pub(super) cancel: CancellationToken,
}

impl CloneWork {
    pub(super) async fn run(self) {
        let finished = self.clone_and_register().await;
        let host = self.remote.identity.host().to_string();
        let secrets = self.source.secrets();
        self.registry.update(&self.job_id, |job| {
            let command = job.command();
            match finished {
                Ok((outcome, project)) => {
                    job.status = CloneJobStatus::Succeeded;
                    job.outcome = Some(outcome);
                    job.project = Some(project);
                }
                Err(Failure::Clone(error)) => {
                    job.status = if error.code == CloneErrorCode::Cancelled {
                        CloneJobStatus::Cancelled
                    } else {
                        CloneJobStatus::Failed
                    };
                    let output = redact(&error.raw_output, &secrets);
                    job.error = Some(error.with_output(output, command));
                }
                Err(Failure::Service(error)) => {
                    job.status = CloneJobStatus::Failed;
                    let problem = redact(&error.to_string(), &secrets);
                    job.error = Some(CloneError::service(&host, &problem, command));
                }
            }
        });
    }

    async fn clone_and_register(&self) -> Result<(CloneOutcome, Project), Failure> {
        self.not_cancelled()?;
        let outcome = match self.plan {
            DestinationPlan::Register => CloneOutcome::RegisteredExisting,
            DestinationPlan::Clone => {
                self.clone_repository().await?;
                CloneOutcome::Cloned
            }
        };
        self.not_cancelled()?;
        self.registry.update(&self.job_id, |job| {
            job.progress = CloneProgress::at(CloneStage::Registering);
        });
        Ok((outcome, self.register().await?))
    }

    /// A job cancelled (or the service stopping) before git started, or
    /// before registering, starts nothing more.
    fn not_cancelled(&self) -> Result<(), Failure> {
        if !self.cancel.is_cancelled() {
            return Ok(());
        }
        let host = self.remote.identity.host();
        Err(Failure::Clone(CloneError::new(
            CloneErrorCode::Cancelled,
            None,
            host,
        )))
    }

    /// Register the project and give it exactly the requested settings (none
    /// requested: every setting at its default), as one step for the caller:
    /// settings that cannot be applied remove the project again, so a retry
    /// registers and applies them instead of finding the project "already
    /// present" without them.
    pub(super) async fn register(&self) -> Result<Project, AppError> {
        let path = self.destination.path.to_string_lossy();
        let project =
            service::create_project_with_free_name(&self.pool, &self.names, &path).await?;
        self.host.project_added();
        let none = BTreeMap::new();
        let settings = self.settings.as_ref().map_or(&none, |s| &s.settings);
        if let Err(error) = portable_settings::apply(&self.pool, project.id, settings).await {
            return Err(
                match service::delete_project(&self.pool, project.id).await {
                    Ok(_) => error,
                    Err(undo) => AppError::internal(format!(
                        "{error}; the project could not be removed again either: {undo}"
                    )),
                },
            );
        }
        repository::get_project(&self.pool, project.id).await
    }

    /// Clone into a staging folder of this job's own, then move it to the
    /// destination. Every failure removes that folder and nothing else; the
    /// destination is only ever taken when it is missing or an empty folder.
    async fn clone_repository(&self) -> Result<(), Failure> {
        let host = self.remote.identity.host().to_string();
        let root = self.destination.root.clone();
        let staged = blocking(move || {
            let root = Folder::open_root(&root)?;
            let staging = Staging::create(&root)?;
            Ok::<_, PlaceError>((root, staging))
        })
        .await?;
        let (root, staging) = staged.map_err(|error| place_failure(error, &host))?;
        let run = self.run_git(&staging).await;
        let (staging, moved) = match run {
            Ok(CloneRun {
                end: CloneRunEnd::Succeeded,
                ..
            }) => self.publish(root, staging).await?,
            Ok(run) => (staging, Err(Failure::Clone(self.run_error(run)))),
            Err(failure) => (staging, Err(failure)),
        };
        let Err(mut failure) = moved else {
            return Ok(());
        };
        let path = staging.path();
        // The clone's own failure is what the job reports; one removing the
        // partial clone is added to it (the startup sweep retries that).
        let problem = match blocking(move || staging.remove()).await {
            Ok(Ok(())) => None,
            Ok(Err(problem)) => Some(problem.to_string()),
            Err(problem) => Some(problem.to_string()),
        };
        if let (Some(problem), Failure::Clone(error)) = (problem, &mut failure) {
            error.raw_output.push_str(&format!(
                "\nCadencr could not remove the partial clone at {}: {problem}",
                path.display()
            ));
        }
        Err(failure)
    }

    /// Walk to the destination's folder again (creating what is missing,
    /// never through a link) and move the staged clone there. The staging
    /// folder comes back for the caller to remove when that failed.
    async fn publish(
        &self,
        root: Folder,
        staging: Staging,
    ) -> Result<(Staging, Result<(), Failure>), Failure> {
        let host = self.remote.identity.host().to_string();
        let key = self.destination.key.clone();
        let (staging, published) = blocking(move || {
            let published = place::parent_of(&root, &key, true).and_then(|found| {
                let (parent, name) =
                    found.ok_or_else(|| PlaceError::Io(std::io::ErrorKind::NotFound.into()))?;
                staging.publish(&parent, &name)
            });
            (staging, published)
        })
        .await?;
        Ok((
            staging,
            published.map_err(|error| place_failure(error, &host)),
        ))
    }

    async fn run_git(&self, staging: &Staging) -> Result<CloneRun, Failure> {
        let host = self.remote.identity.host();
        let destination = staging.path();
        let ssh_command = run::batch_ssh_command(&self.destination.root).await;
        let spec = CloneSpec {
            url: &self.source.public_url,
            auth: self.source.auth.as_ref(),
            destination: &destination,
            protocols: &self.source.protocols,
            ssh_command,
        };
        let registry = self.registry.clone();
        let job_id = self.job_id.clone();
        run::run_git_clone(&spec, &self.cancel, |progress| {
            registry.update(&job_id, |job| job.progress = progress);
        })
        .await
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => Failure::Clone(
                CloneError::new(CloneErrorCode::GitMissing, None, host)
                    .with_output(error.to_string(), String::new()),
            ),
            _ => io_failure(error, host),
        })
    }

    fn run_error(&self, run: CloneRun) -> CloneError {
        let host = self.remote.identity.host();
        let (code, detail) = match run.end {
            CloneRunEnd::Cancelled => (CloneErrorCode::Cancelled, None),
            CloneRunEnd::Stalled => (
                CloneErrorCode::HostUnreachable,
                Some(CloneErrorDetail::Timeout),
            ),
            _ => error::classify(&run.output, self.remote.transport),
        };
        CloneError::new(code, detail, host).with_output(run.output, String::new())
    }
}

pub(super) enum Failure {
    Clone(CloneError),
    Service(AppError),
}

impl From<AppError> for Failure {
    fn from(error: AppError) -> Self {
        Self::Service(error)
    }
}

fn place_failure(error: PlaceError, host: &str) -> Failure {
    match error {
        PlaceError::Unsafe(problem) => Failure::Clone(
            CloneError::new(
                CloneErrorCode::DestinationConflict,
                Some(CloneErrorDetail::UnsafePath),
                host,
            )
            .with_output(problem, String::new()),
        ),
        PlaceError::Io(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            Failure::Clone(CloneError::new(
                CloneErrorCode::DestinationConflict,
                Some(CloneErrorDetail::NotEmpty),
                host,
            ))
        }
        PlaceError::Io(error) => io_failure(error, host),
    }
}

fn io_failure(error: std::io::Error, host: &str) -> Failure {
    let code = match error.kind() {
        std::io::ErrorKind::StorageFull => CloneErrorCode::DiskFull,
        _ => CloneErrorCode::Unknown,
    };
    Failure::Clone(CloneError::new(code, None, host).with_output(error.to_string(), String::new()))
}
