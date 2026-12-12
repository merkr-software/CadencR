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
use crate::domain::mesh::peer_api::PeerApi;
use crate::domain::projects::clone::error::CloneError;
use crate::domain::projects::clone::jobs::CloneJobStatus;
use crate::domain::projects::portable_settings;
use crate::domain::projects::repository::get_project;
use crate::error::AppError;

const POLL_EVERY: Duration = Duration::from_secs(1);
/// Polls in a row the peer may miss (a network blip) before the wait gives
/// up; the clone itself goes on there either way.
const MISSED_POLLS: u32 = 5;
/// A clone still running after this is left to finish there; the agent
/// retries the spawn later.
const CLONE_BUDGET: Duration = Duration::from_secs(15 * 60);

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
    let (origin_url, identity) = origin_of(state, local).await?;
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
/// polled to its end; a failure keeps its typed `CloneError`).
pub(crate) async fn find_or_clone_origin(
    state: &AppState,
    peer: &PeerApi<'_>,
    origin: &ProjectOrigin<'_>,
) -> Result<PeerProject, AppError> {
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
    let project = wait_for_clone(peer, job, origin.url).await?;
    Ok(PeerProject {
        id: project.id,
        name: project.name,
        cloned: true,
    })
}

async fn origin_of(state: &AppState, local: &TargetProject) -> Result<(String, String), AppError> {
    let project = get_project(&state.read_pool, local.id).await?;
    match (project.origin_url, project.origin_identity) {
        (Some(url), Some(identity)) => Ok((url, identity)),
        _ => Err(AppError::coded(
            StatusCode::CONFLICT,
            "PROJECT_NO_ORIGIN",
            format!(
                "Project {} has no git remote `origin`, so no other machine can get it. Add \
                 one and push the branch, then retry.",
                local.name
            ),
        )),
    }
}

/// Everything but unreserved URL characters is escaped.
const QUERY_VALUE: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

fn by_origin_path(identity: &str) -> String {
    let identity = percent_encoding::utf8_percent_encode(identity, QUERY_VALUE);
    format!("/api/projects/by-origin?identity={identity}")
}

async fn wait_for_clone(
    peer: &PeerApi<'_>,
    mut job: CloneJobView,
    origin_url: &str,
) -> Result<ProjectRef, AppError> {
    let started = Instant::now();
    let mut missed = 0;
    loop {
        match job.status {
            CloneJobStatus::Running if started.elapsed() < CLONE_BUDGET => {
                tokio::time::sleep(POLL_EVERY).await;
                let path = format!("/api/projects/clone-jobs/{}", job.job_id);
                match peer.get(&path).await {
                    Ok(next) => {
                        job = next;
                        missed = 0;
                    }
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
                return job.project.ok_or_else(|| {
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
    fn the_identity_is_sent_as_a_query_value() {
        assert_eq!(
            by_origin_path("github.com/acme/app"),
            "/api/projects/by-origin?identity=github.com%2Facme%2Fapp"
        );
        assert_eq!(
            by_origin_path("[::1]:2222/o/r"),
            "/api/projects/by-origin?identity=%5B%3A%3A1%5D%3A2222%2Fo%2Fr"
        );
    }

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
