//! The clone itself, in its own task: git into a staging folder, the move
//! into place, then the project registered and given its settings.

use std::path::{Path, PathBuf};

use sqlx::SqlitePool;
use tokio_util::sync::CancellationToken;

use super::destination::{self, DestinationPlan};
use super::error::{self, CloneError, CloneErrorCode, CloneErrorDetail};
use super::jobs::{CloneJobRegistry, CloneJobStatus, CloneOutcome};
use super::progress::{CloneProgress, CloneStage};
use super::run::{self, CloneRun, CloneRunEnd};
use super::{job_command, service_error};
use crate::domain::projects::models::Project;
use crate::domain::projects::portable_settings::{self, PortableProjectSettings};
use crate::domain::projects::remote_identity::ParsedRemote;
use crate::domain::projects::{repository, service};
use crate::error::AppError;

/// Where git clones before the result is moved to `destination`: a hidden
/// sibling, so the rename stays on one file system.
pub(super) fn staging_dir(destination: &Path) -> PathBuf {
    let name = destination
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    destination.with_file_name(format!(".{name}.cadencr-clone"))
}

pub(super) struct CloneWork {
    pub(super) pool: SqlitePool,
    pub(super) registry: CloneJobRegistry,
    pub(super) job_id: String,
    pub(super) url: String,
    pub(super) remote: ParsedRemote,
    pub(super) destination: PathBuf,
    pub(super) plan: DestinationPlan,
    pub(super) settings: Option<PortableProjectSettings>,
    pub(super) cancel: CancellationToken,
}

impl CloneWork {
    pub(super) async fn run(self) {
        let finished = self.clone_and_register().await;
        let host = self.remote.identity.host().to_string();
        self.registry.update(&self.job_id, |job| {
            let command = job_command(job);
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
                    let output = error.raw_output.clone();
                    job.error = Some(error.with_output(output, command));
                }
                Err(Failure::Service(error)) => {
                    job.status = CloneJobStatus::Failed;
                    job.error = Some(service_error(&host, &error.to_string(), command));
                }
            }
        });
    }

    async fn clone_and_register(&self) -> Result<(CloneOutcome, Project), Failure> {
        let outcome = match self.plan {
            DestinationPlan::Register => CloneOutcome::RegisteredExisting,
            DestinationPlan::Clone => {
                self.clone_repository().await?;
                CloneOutcome::Cloned
            }
        };
        self.set_stage(CloneStage::Registering);
        let name = destination::project_name(&self.pool, &self.remote.identity).await?;
        let path = self.destination.to_string_lossy();
        let project = service::create_project(&self.pool, &name, &path).await?;
        if let Some(settings) = &self.settings {
            portable_settings::apply(&self.pool, project.id, &settings.settings).await?;
        }
        Ok((
            outcome,
            repository::get_project(&self.pool, project.id).await?,
        ))
    }

    /// Clone into the staging folder, then move it to the destination. Every
    /// failure removes the staging folder; the destination is only ever
    /// replaced when it is an empty folder.
    async fn clone_repository(&self) -> Result<(), Failure> {
        let host = self.remote.identity.host();
        let staging = staging_dir(&self.destination);
        // A staging folder left by an earlier run cut short: this job owns
        // the repository now (`claim`), so it is stale.
        if let Some(problem) = remove_folder(&staging).await {
            return Err(Failure::Clone(
                CloneError::new(CloneErrorCode::Unknown, None, host)
                    .with_output(problem, String::new()),
            ));
        }
        let run = self.run_git(&staging).await;
        let moved = match run {
            Ok(CloneRun {
                end: CloneRunEnd::Succeeded,
                ..
            }) => tokio::fs::rename(&staging, &self.destination)
                .await
                .map_err(|error| io_failure(error, host)),
            Ok(run) => Err(Failure::Clone(self.run_error(run))),
            Err(failure) => Err(failure),
        };
        let Err(mut failure) = moved else {
            return Ok(());
        };
        if let (Some(problem), Failure::Clone(error)) =
            (remove_folder(&staging).await, &mut failure)
        {
            error.raw_output.push_str(&format!("\n{problem}"));
        }
        Err(failure)
    }

    async fn run_git(&self, staging: &Path) -> Result<CloneRun, Failure> {
        let host = self.remote.identity.host();
        if let Some(parent) = staging.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| io_failure(error, host))?;
        }
        let registry = self.registry.clone();
        let job_id = self.job_id.clone();
        run::run_git_clone(&self.url, staging, &self.cancel, |progress| {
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

    fn set_stage(&self, stage: CloneStage) {
        self.registry.update(&self.job_id, |job| {
            job.progress = CloneProgress {
                stage,
                percent: None,
                transfer: None,
            };
        });
    }
}

/// Remove `folder` if it is there; returns the problem when it could not be.
async fn remove_folder(folder: &Path) -> Option<String> {
    match tokio::fs::remove_dir_all(folder).await {
        Ok(()) => None,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => Some(format!(
            "Cadencr could not remove the partial clone at {}: {error}",
            folder.display()
        )),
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

fn io_failure(error: std::io::Error, host: &str) -> Failure {
    let code = match error.kind() {
        std::io::ErrorKind::StorageFull => CloneErrorCode::DiskFull,
        _ => CloneErrorCode::Unknown,
    };
    Failure::Clone(CloneError::new(code, None, host).with_output(error.to_string(), String::new()))
}
