//! The project a conversation handed to another machine lands in there:
//! found by its normalized git remote, or cloned with this machine's
//! portable settings. Clone failures reach the agent typed
//! (`CloneError`), with what to do about them.

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::spawn_resolve::TargetProject;
use crate::app_state::AppState;
use crate::domain::mesh::launch_origin::project_origin;
use crate::domain::mesh::peer_api::{by_origin_path, PeerApi};
use crate::domain::projects::clone::error::CloneError;
use crate::domain::projects::clone::jobs::CloneJobStatus;
use crate::domain::projects::portable_settings;
use crate::error::AppError;

const POLL_EVERY: Duration = Duration::from_secs(1);
/// Polls in a row the peer may miss (a network blip) before the wait gives
/// up; the clone itself goes on there either way.
const MISSED_POLLS: u32 = 5;
/// A clone still running after this (restarts included) is left to finish
/// there; the agent retries the spawn later.
const CLONE_BUDGET: Duration = Duration::from_secs(15 * 60);
/// Times a clone whose job the peer lost (it restarted) is looked up and
/// started again before the caller is told to retry later.
const MAX_RESTARTS: u32 = 2;

/// The project on the peer, and whether it was cloned for this call.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct PeerProject {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) cloned: bool,
}

#[derive(Debug, Deserialize)]
struct ProjectRef {
    id: i64,
    name: String,
}

#[derive(Debug, Deserialize)]
struct CloneJobView {
    job_id: String,
    status: CloneJobStatus,
    project: Option<ProjectRef>,
    error: Option<CloneError>,
}

pub(super) async fn find_or_clone(
    state: &AppState,
    peer: &PeerApi<'_>,
    local: &TargetProject,
) -> Result<PeerProject, AppError> {
    let (origin_url, identity) = project_origin(state, local.id).await?;
    let origin = ProjectOrigin {
        url: &origin_url,
        identity: &identity,
        settings_from: Some(local.id),
    };
    find_or_clone_origin(state, peer, &origin).await
}

/// A project as another machine finds it: by its normalized remote, cloned
/// from `url` when missing, with `settings_from`'s portable settings here.
pub(crate) struct ProjectOrigin<'a> {
    pub(crate) url: &'a str,
    pub(crate) identity: &'a str,
    /// This machine's project whose settings travel; `None` keeps the
    /// clone's defaults.
    pub(crate) settings_from: Option<i64>,
}

/// The project on `peer`, found by its origin or cloned there (the clone
/// polled to its end; a failure keeps its typed `CloneError`). Clone jobs
/// live in the peer's memory: one lost to a restart there is looked up by
/// origin again (it may have finished), then started again.
pub(crate) async fn find_or_clone_origin(
    state: &AppState,
    peer: &PeerApi<'_>,
    origin: &ProjectOrigin<'_>,
) -> Result<PeerProject, AppError> {
    let deadline = Instant::now() + CLONE_BUDGET;
    for _ in 0..=MAX_RESTARTS {
        let found: Option<ProjectRef> = peer
            .get_unless(&by_origin_path(origin.identity), "PROJECT_ORIGIN_NOT_FOUND")
            .await?;
        if let Some(project) = found {
            return Ok(PeerProject {
                id: project.id,
                name: project.name,
                cloned: false,
            });
        }
        let settings = match origin.settings_from {
            Some(id) => Some(portable_settings::export(&state.read_pool, id).await?),
            None => None,
        };
        let job: CloneJobView = peer
            .post(
                "/api/projects/clone",
                &json!({ "remote_url": origin.url, "settings": settings }),
                None,
            )
            .await?;
        if let Some(project) = wait_for_clone(peer, job, origin.url, deadline).await? {
            return Ok(PeerProject {
                id: project.id,
                name: project.name,
                cloned: true,
            });
        }
    }
    Err(AppError::coded(
        StatusCode::SERVICE_UNAVAILABLE,
        "MESH_PEER_CLONE_INTERRUPTED",
        format!(
            "{} kept losing its clone of {} (it restarted). Retry the spawn later.",
            peer.name(),
            origin.url
        ),
    ))
}

/// The cloned project, or `None` when the peer no longer knows the job
/// (its clone-job route answers `NOT_FOUND`).
async fn wait_for_clone(
    peer: &PeerApi<'_>,
    mut job: CloneJobView,
    origin_url: &str,
    deadline: Instant,
) -> Result<Option<ProjectRef>, AppError> {
    let mut missed = 0;
    loop {
        match job.status {
            CloneJobStatus::Running if Instant::now() < deadline => {
                tokio::time::sleep(POLL_EVERY).await;
                let path = format!("/api/projects/clone-jobs/{}", job.job_id);
                match peer.get_unless(&path, "NOT_FOUND").await {
                    Ok(Some(next)) => {
                        job = next;
                        missed = 0;
                    }
                    Ok(None) => return Ok(None),
                    Err(error) if is_unreachable(&error) && missed < MISSED_POLLS => missed += 1,
                    Err(error) => return Err(error),
                }
            }
            CloneJobStatus::Running => {
                return Err(AppError::coded(
                    StatusCode::GATEWAY_TIMEOUT,
                    "MESH_PEER_CLONE_TIMEOUT",
                    format!(
                        "{} is still cloning {origin_url} (job {}). Retry the spawn once it \
                         has finished.",
                        peer.name(),
                        job.job_id
                    ),
                ))
            }
            CloneJobStatus::Succeeded => {
                return job.project.map(Some).ok_or_else(|| {
                    AppError::internal(format!(
                        "clone job {} succeeded without a project",
                        job.job_id
                    ))
                })
            }
            CloneJobStatus::Failed | CloneJobStatus::Cancelled => {
                return Err(clone_failed(peer, &job, origin_url))
            }
        }
    }
}

fn is_unreachable(error: &AppError) -> bool {
    matches!(
        error,
        AppError::Coded {
            code: "MESH_PEER_UNREACHABLE",
            ..
        }
    )
}

fn clone_failed(peer: &PeerApi<'_>, job: &CloneJobView, origin_url: &str) -> AppError {
    let Some(error) = &job.error else {
        return AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PEER_CLONE_FAILED",
            format!(
                "{} could not clone {origin_url}: the clone was {}",
                peer.name(),
                if job.status == CloneJobStatus::Cancelled {
                    "cancelled"
                } else {
                    "failed"
                }
            ),
        );
    };
    AppError::coded(
        StatusCode::BAD_GATEWAY,
        "MESH_PEER_CLONE_FAILED",
        format!(
            "{} could not clone {origin_url} ({}): {} {}",
            peer.name(),
            error.code.envelope_code(),
            error.message,
            error.hint
        ),
    )
    .with_public_details(json!({ "node_id": peer.id(), "clone_error": error }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_job_reads_as_its_typed_clone_error() {
        let job: CloneJobView = serde_json::from_value(json!({
            "job_id": "j1", "status": "failed", "project": null,
            "error": {
                "code": "auth_failed", "detail": "ssh_key",
                "message": "The host refused this machine's SSH keys.",
                "hint": "Add this machine's key to the forge.",
                "raw_output": "", "git_command": "git clone …"
            }
        }))
        .unwrap();
        let error = job.error.as_ref().unwrap();
        assert_eq!(serde_json::to_value(error.code).unwrap(), "auth_failed");
    }
}
