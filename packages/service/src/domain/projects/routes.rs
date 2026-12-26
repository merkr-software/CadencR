use axum::extract::{Json, Path, State};
use axum::routing::get;
use axum::Router;
use serde::Serialize;

use crate::domain::projects::icon;
use crate::domain::projects::models::*;
use crate::domain::projects::service;
use crate::domain::projects::state::ProjectsContext;
use crate::domain::settings_allowlist;
use crate::domain::settings_store;
use crate::domain::workspace::routes::{
    SettingsFileResponse, WriteSettingsFileRequest, WriteSettingsFileResponse,
};
use crate::error::AppError;

#[derive(Serialize, utoipa::ToSchema)]
#[schema(as = ProjectsSuccessResponse)]
pub struct SuccessResponse {
    pub success: bool,
}

#[utoipa::path(get, path = "/api/projects", responses((status = 200, body = Vec<Project>)))]
pub async fn list_projects_handler(
    State(state): State<ProjectsContext>,
) -> Result<Json<Vec<Project>>, AppError> {
    Ok(Json(service::list_projects(&state.read_pool).await?))
}

#[utoipa::path(post, path = "/api/projects", request_body = CreateProjectRequest, responses((status = 200, body = Project)))]
pub async fn create_project_handler(
    State(state): State<ProjectsContext>,
    Json(body): Json<CreateProjectRequest>,
) -> Result<Json<Project>, AppError> {
    let project = service::create_project(&state.write_pool, &body.name, &body.path).await?;
    state.host.project_added();
    Ok(Json(project))
}

/// Rename the project and/or move its folder (see `relocation`). Runs in its
/// own task: a client that goes away must not stop a move half done.
#[utoipa::path(patch, path = "/api/projects/{id}", params(("id" = i64, Path,)),
    request_body = UpdateProjectRequest,
    responses(
        (status = 200, body = UpdateProjectResponse),
        (status = 400, description = "BAD_REQUEST: invalid name or destination"),
        (status = 404, description = "NOT_FOUND"),
        (status = 409, description = "CONFLICT: destination taken, folder missing, or the project is busy"),
    ))]
pub async fn update_project_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateProjectRequest>,
) -> Result<Json<UpdateProjectResponse>, AppError> {
    tokio::spawn(async move {
        crate::domain::projects::relocation::update_project(&state, id, body).await
    })
    .await
    .map_err(|error| AppError::internal(format!("project update task failed: {error}")))?
    .map(Json)
}

#[utoipa::path(delete, path = "/api/projects/{id}", params(("id" = i64, Path,)), responses((status = 200, body = SuccessResponse)))]
pub async fn delete_project_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
) -> Result<Json<SuccessResponse>, AppError> {
    let feature_ids = service::delete_project(&state.write_pool, id).await?;
    state.host.release_tabs(&feature_ids);
    // The rows are already gone, so the setup's final state cannot be stored
    // (the foreign key refuses it); its processes still stop.
    crate::domain::workflow::worktree::cancel_setups(&state.worktree_setup_runs, &feature_ids)
        .await;
    state.host.forget_sessions(&feature_ids).await?;
    Ok(Json(SuccessResponse { success: true }))
}

#[utoipa::path(
    get,
    path = "/api/projects/{id}/publication-readiness",
    params(("id" = i64, Path,)),
    responses(
        (status = 200, body = PublicationReadinessResponse),
        (status = 400, description = "Project is not an authored provider"),
        (status = 404, description = "Project does not exist")
    )
)]
pub async fn get_project_publication_readiness_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
) -> Result<Json<PublicationReadinessResponse>, AppError> {
    Ok(Json(
        crate::domain::projects::publication_readiness::inspect(&state.read_pool, id).await?,
    ))
}

#[utoipa::path(get, path = "/api/projects/{id}/settings", params(("id" = i64, Path,)), responses((status = 200, body = Vec<ProjectSetting>)))]
pub async fn get_project_settings_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<ProjectSetting>>, AppError> {
    Ok(Json(
        service::get_project_settings(&state.read_pool, id).await?,
    ))
}

#[utoipa::path(put, path = "/api/projects/{id}/settings", params(("id" = i64, Path,)), request_body = SetProjectSettingRequest, responses((status = 200, body = SuccessResponse)))]
pub async fn set_project_setting_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
    Json(body): Json<SetProjectSettingRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    check_project_setting(&body.key, &body.value)?;
    service::set_project_setting(&state.write_pool, id, &body.key, &body.value).await?;
    if body.key == settings_allowlist::PREFERRED_MACHINE_KEY {
        state.host.preferred_machine_changed(id).await?;
    }
    Ok(Json(SuccessResponse { success: true }))
}

/// Refuse a key the project scope does not have, and a value its key's spec
/// refuses: stored anyway, it would fail every later read of the key.
fn check_project_setting(key: &str, value: &str) -> Result<(), AppError> {
    if !settings_allowlist::is_project_key_allowed(key) {
        return Err(AppError::BadRequest(format!(
            "unknown project settings key: {key}"
        )));
    }
    if settings_store::registry::project_spec(key).is_some_and(|spec| !spec.is_valid(value)) {
        return Err(AppError::BadRequest(format!(
            "invalid value for project setting {key}"
        )));
    }
    Ok(())
}

#[utoipa::path(get, path = "/api/projects/{id}/settings-file", params(("id" = i64, Path,)), responses((status = 200, body = SettingsFileResponse)))]
pub async fn get_project_settings_file_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
) -> Result<Json<SettingsFileResponse>, AppError> {
    let (path, content, warnings) =
        settings_store::project_read_for_edit(&state.read_pool, id).await?;
    Ok(Json(SettingsFileResponse {
        path: path.display().to_string(),
        content,
        warnings,
    }))
}

#[utoipa::path(put, path = "/api/projects/{id}/settings-file", params(("id" = i64, Path,)), request_body = WriteSettingsFileRequest, responses((status = 200, body = WriteSettingsFileResponse)))]
pub async fn put_project_settings_file_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
    Json(body): Json<WriteSettingsFileRequest>,
) -> Result<Json<WriteSettingsFileResponse>, AppError> {
    let pin = || {
        settings_store::project_get(
            &state.read_pool,
            id,
            settings_allowlist::PREFERRED_MACHINE_KEY,
        )
    };
    // The editor is how an unreadable file gets repaired: a value that could
    // not be read before counts as changed.
    let before = pin().await;
    let warnings =
        settings_store::project_write_content(&state.write_pool, id, &body.content).await?;
    // An invalid value is reported in `warnings` and shared with nobody.
    let changed = match (before, pin().await) {
        (_, Err(_)) => false,
        (Ok(before), Ok(after)) => before != after,
        (Err(_), Ok(_)) => true,
    };
    // `preferred_machine` is shared by every machine.
    if changed {
        state.host.preferred_machine_changed(id).await?;
    }
    Ok(Json(WriteSettingsFileResponse { warnings }))
}

pub fn projects_router() -> Router<ProjectsContext> {
    Router::new()
        .route(
            "/api/projects",
            get(list_projects_handler).post(create_project_handler),
        )
        .route(
            "/api/projects/{id}",
            axum::routing::delete(delete_project_handler).patch(update_project_handler),
        )
        .route(
            "/api/projects/{id}/publication-readiness",
            get(get_project_publication_readiness_handler),
        )
        .route(
            "/api/projects/{id}/settings",
            get(get_project_settings_handler).put(set_project_setting_handler),
        )
        .route(
            "/api/projects/{id}/settings-file",
            get(get_project_settings_file_handler).put(put_project_settings_file_handler),
        )
        .route(
            "/api/projects/{id}/icon-candidates",
            get(icon::scan_project_icons_handler),
        )
        .route(
            "/api/projects/{id}/icon",
            get(icon::get_project_icon_handler),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_setting_write_needs_a_known_key_and_a_value_its_spec_accepts() {
        for (key, value) in [
            ("preferred_machine", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"),
            ("preferred_machine", ""),
            ("default_worktree_mode", "skip"),
            ("branch_prefix", ""),
            ("branch_prefix", "rle/"),
        ] {
            assert!(check_project_setting(key, value).is_ok(), "{key}={value:?}");
        }
        for (key, value) in [
            ("preferred_machine", "Studio"),
            ("default_worktree_mode", "clone"),
            ("default_worktree_mode", ""),
            ("theme_current", "dark"),
        ] {
            assert!(
                matches!(
                    check_project_setting(key, value),
                    Err(AppError::BadRequest(_))
                ),
                "{key}={value:?}"
            );
        }
    }
}
