//! HTTP surface of project identity and clone on demand. A remote machine's
//! client calls the same endpoints to find or clone a project there.

use axum::extract::{Extension, Json, Path, Query, State};
use axum::routing::{get, post};
use axum::Router;
use serde::Deserialize;
use utoipa::IntoParams;

use super::jobs::CloneJob;
use super::{CloneCaller, CloneProjectRequest};
use crate::app_state::AppState;
use crate::domain::projects::models::Project;
use crate::domain::projects::origin;
use crate::domain::projects::portable_settings::{self, PortableProjectSettings};
use crate::domain::projects::remote_identity::{self, RemoteIdentity};
use crate::error::AppError;
use crate::remote::RemoteContext;

/// Exactly one of `url` and `identity`.
#[derive(Debug, Deserialize, IntoParams)]
pub struct ByOriginQuery {
    /// A raw remote URL, in any form git accepts.
    pub url: Option<String>,
    /// A normalized identity as the API returns it (`host[:port]/owner/repo`,
    /// `[::1]:2222/o/r`): read as an identity, never as a URL.
    pub identity: Option<String>,
}

impl ByOriginQuery {
    fn identity(&self) -> Result<RemoteIdentity, AppError> {
        let parsed = match (&self.url, &self.identity) {
            (Some(url), None) => remote_identity::normalize(url),
            (None, Some(identity)) => remote_identity::parse_identity(identity),
            _ => {
                return Err(AppError::BadRequest(
                    "give exactly one of url and identity".into(),
                ))
            }
        };
        parsed.map_err(|error| AppError::BadRequest(format!("invalid remote: {error}")))
    }
}

#[utoipa::path(get, path = "/api/projects/by-origin", params(ByOriginQuery),
    responses(
        (status = 200, body = Project),
        (status = 400, description = "BAD_REQUEST: not a git remote URL or identity, or not exactly one of them"),
        (status = 404, description = "PROJECT_ORIGIN_NOT_FOUND: no project here has this remote"),
    ))]
pub async fn get_project_by_origin_handler(
    State(state): State<AppState>,
    Query(query): Query<ByOriginQuery>,
) -> Result<Json<Project>, AppError> {
    let identity = query.identity()?;
    Ok(Json(
        origin::find_by_origin(&state.write_pool, &state.project_origins, &identity).await?,
    ))
}

#[utoipa::path(get, path = "/api/projects/{id}/portable-settings", params(("id" = i64, Path,)),
    responses(
        (status = 200, body = PortableProjectSettings),
        (status = 404, description = "NOT_FOUND"),
    ))]
pub async fn get_portable_settings_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<PortableProjectSettings>, AppError> {
    Ok(Json(portable_settings::export(&state.read_pool, id).await?))
}

/// Start cloning a repository as a project; poll the returned job.
#[utoipa::path(post, path = "/api/projects/clone", request_body = CloneProjectRequest,
    responses(
        (status = 200, body = CloneJob, description = "The clone job, finished at once when the project is already here"),
        (status = 400, description = "BAD_REQUEST: invalid URL or settings"),
        (status = 403, description = "CLONE_LOCAL_SOURCE_FORBIDDEN: a local path or file:// URL asked through the remote listener"),
        (status = 409, description = "CLONE_DESTINATION_CONFLICT: the clone folder holds something else; `details` is a CloneError"),
        (status = 503, description = "CLONE_SERVICE_STOPPING: this machine's service is stopping"),
    ))]
pub async fn clone_project_handler(
    State(state): State<AppState>,
    remote: Option<Extension<RemoteContext>>,
    Json(body): Json<CloneProjectRequest>,
) -> Result<Json<CloneJob>, AppError> {
    // Only the remote listener's router carries a `RemoteContext`.
    let caller = match remote {
        Some(_) => CloneCaller::Remote,
        None => CloneCaller::Local,
    };
    Ok(Json(
        super::start(
            super::CloneContext {
                pool: &state.write_pool,
                jobs: &state.clone_jobs,
                origins: &state.project_origins,
                caller,
            },
            body,
        )
        .await?,
    ))
}

#[utoipa::path(get, path = "/api/projects/clone-jobs/{job_id}", params(("job_id" = String, Path,)),
    responses((status = 200, body = CloneJob), (status = 404, description = "NOT_FOUND")))]
pub async fn get_clone_job_handler(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<CloneJob>, AppError> {
    state
        .clone_jobs
        .get(&job_id)
        .map(Json)
        .ok_or_else(|| AppError::NotFound(format!("clone job {job_id} not found")))
}

/// Cancel a running clone: while git runs, the job then ends `cancelled`;
/// once the project is being registered, the cancel comes too late and the
/// job ends as it would have.
#[utoipa::path(delete, path = "/api/projects/clone-jobs/{job_id}", params(("job_id" = String, Path,)),
    responses((status = 200, body = CloneJob), (status = 404, description = "NOT_FOUND")))]
pub async fn cancel_clone_job_handler(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<CloneJob>, AppError> {
    state
        .clone_jobs
        .cancel(&job_id)
        .map(Json)
        .ok_or_else(|| AppError::NotFound(format!("clone job {job_id} not found")))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/projects/by-origin",
            get(get_project_by_origin_handler),
        )
        .route("/api/projects/clone", post(clone_project_handler))
        .route(
            "/api/projects/clone-jobs/{job_id}",
            get(get_clone_job_handler).delete(cancel_clone_job_handler),
        )
        .route(
            "/api/projects/{id}/portable-settings",
            get(get_portable_settings_handler),
        )
}
