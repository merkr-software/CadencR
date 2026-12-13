use axum::extract::{Json, Path, Query, State};
use axum::routing::{get, post, put};
use axum::Router;
use serde::Deserialize;
use tracing::debug;

use crate::app_state::AppState;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::features::launch_branch::check_composer_launch;
use crate::domain::features::models::*;
use crate::domain::features::service;
use crate::domain::features::title::lock_title_updates;
use crate::domain::features::worktree_settings::validate_reuse_branch_for_project;
use crate::domain::features::worktree_validation::validate_worktree_mode;
use crate::domain::mcp::control::merge_follow::{settle_gone_workers, Gone};
use crate::domain::terminal::activity::foreground_command_counts_by_feature;
use crate::domain::workflow::ws_sender::{
    send_feature_renamed_envelope, send_feature_updated_envelope,
};
use crate::error::AppError;

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListFeaturesParams {
    pub project_id: i64,
    #[serde(default)]
    pub include_archived: bool,
    #[serde(default)]
    pub archived_only: bool,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ArchivedFeatureCountParams {
    pub project_id: i64,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListFeatureLabelsParams {
    pub project_id: i64,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ResolveWorkingDirParams {
    pub project_id: i64,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListFeatureActivityParams {
    pub project_id: i64,
    #[serde(default)]
    pub include_archived: bool,
}

#[utoipa::path(get, path = "/api/features",
    params(ListFeaturesParams),
    responses((status = 200, body = Vec<Feature>)))]
pub async fn list_features_handler(
    State(state): State<AppState>,
    Query(params): Query<ListFeaturesParams>,
) -> Result<Json<Vec<Feature>>, AppError> {
    let rows = if params.archived_only {
        service::list_archived_by_project(&state.read_pool, params.project_id).await?
    } else {
        service::list_by_project(&state.read_pool, params.project_id, params.include_archived)
            .await?
    };
    Ok(Json(rows))
}

#[utoipa::path(get, path = "/api/features/archived-count",
    params(ArchivedFeatureCountParams),
    responses((status = 200, body = ArchivedFeatureCount)))]
pub async fn get_archived_feature_count_handler(
    State(state): State<AppState>,
    Query(params): Query<ArchivedFeatureCountParams>,
) -> Result<Json<ArchivedFeatureCount>, AppError> {
    let count = service::count_archived_by_project(&state.read_pool, params.project_id).await?;
    Ok(Json(ArchivedFeatureCount { count }))
}

#[utoipa::path(get, path = "/api/features/labels",
    params(ListFeatureLabelsParams),
    responses((status = 200, body = Vec<String>)))]
pub async fn list_feature_labels_handler(
    State(state): State<AppState>,
    Query(params): Query<ListFeatureLabelsParams>,
) -> Result<Json<Vec<String>>, AppError> {
    Ok(Json(
        service::list_labels_by_project(&state.read_pool, params.project_id).await?,
    ))
}

#[utoipa::path(post, path = "/api/features",
    request_body = CreateFeatureRequest,
    responses((status = 200, body = CreateFeatureResponse),
        (status = 409, description = "`launch_branch` cannot be made here (`MESH_*` launch codes)")))]
pub async fn create_feature_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateFeatureRequest>,
) -> Result<Json<CreateFeatureResponse>, AppError> {
    let (worktree_mode, reuse_branch) =
        validate_worktree_mode(&body.worktree_mode, &body.reuse_branch)?;
    // Before the reuse branch's own check: a folder gone here is refused typed.
    let reuse = reuse_branch.as_deref();
    if let Some(made) = check_composer_launch(&state.read_pool, &body, reuse).await? {
        return Ok(Json(made));
    }
    if let Some(branch) = reuse_branch.as_deref() {
        validate_reuse_branch_for_project(&state.read_pool, body.project_id, branch).await?;
    }
    let feature = service::NewFeature {
        project_id: body.project_id,
        title: body.title,
        type_: body.type_,
        worktree_mode,
        reuse_branch,
        base_branch: None,
    };
    let created = match body.launch_key.as_deref() {
        Some(raw) => {
            let key = super::launch_key::parse(raw)?;
            let (created, new) =
                super::launch_key::create_with_key(&state.write_pool, feature, &key).await?;
            // A repeat: the conversation, and its announcement, already exist.
            if !new {
                return Ok(Json(created));
            }
            created
        }
        None => service::create_new_feature(&state.write_pool, feature).await?,
    };
    // Tell every connected client (including remote devices) to refresh their
    // sidebar feature lists so the new conversation appears without a manual
    // refresh.
    state.feature_events_tx.emit(
        created.id,
        Some(body.project_id),
        FeatureEventAction::Created,
    );
    Ok(Json(created))
}

#[utoipa::path(get, path = "/api/features/pinned",
    responses((status = 200, body = Vec<Feature>)))]
pub async fn list_pinned_features_handler(
    State(state): State<AppState>,
) -> Result<Json<Vec<Feature>>, AppError> {
    Ok(Json(service::list_pinned(&state.read_pool).await?))
}

#[utoipa::path(get, path = "/api/features/{id}",
    params(("id" = i64, Path,)),
    responses(
        (status = 200, body = Feature),
        (status = 404, description = "Feature not found"),
    ))]
pub async fn get_feature_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Feature>, AppError> {
    service::get_by_id(&state.read_pool, id)
        .await?
        .map(Json)
        .ok_or_else(|| AppError::NotFound(format!("feature {id} not found")))
}

#[utoipa::path(get, path = "/api/features/activity",
    params(ListFeatureActivityParams),
    responses((status = 200, body = Vec<FeatureActivity>)))]
pub async fn list_feature_activity_handler(
    State(state): State<AppState>,
    Query(params): Query<ListFeatureActivityParams>,
) -> Result<Json<Vec<FeatureActivity>>, AppError> {
    let terminal_counts = foreground_command_counts_by_feature(&state.pty_manager);
    let custom_action_counts = state.custom_action_runs.counts_by_feature().await;
    Ok(Json(
        service::list_activity(
            &state.read_pool,
            params.project_id,
            params.include_archived,
            terminal_counts,
            custom_action_counts,
        )
        .await?,
    ))
}

#[utoipa::path(delete, path = "/api/features/{id}",
    params(("id" = i64, Path,)),
    responses((status = 200, body = SuccessResponse)))]
pub async fn delete_feature_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<SuccessResponse>, AppError> {
    // `/api/terminal/kill` spares the editor PTY on purpose (it doubles as the
    // sidebar's "close activity" action), so a deleted feature would otherwise
    // leave its Neovim running against rows that no longer exist. Not running is
    // the common case, hence the ignored error.
    if let Err(error) = state.neovim_manager.stop(id).await {
        debug!(%error, feature_id = id, "no neovim to stop before feature deletion");
    }
    // Before the rows go: the setup records its cancellation, then its
    // settings are deleted with the feature.
    crate::domain::workflow::worktree::cancel_setups(&state.worktree_setup_runs, &[id]).await;
    // While the worker's rows exist: its lead's report names it.
    settle_gone_workers(&state, &[id], Gone::Deleted).await?;
    service::delete_feature(&state.write_pool, &state.read_pool, id).await?;
    let runtime_cleanup = state.session_runtimes.retire_feature(id).await;
    state.persistence_health.forget_feature(id).await;
    // Its custom tabs' backends stop now, not when their leases lapse.
    state.plugin_tab_presence.release_features(&[id]);
    state
        .session_status_tx
        .forget_deleted_sessions(&state.write_pool)
        .await?;
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Deleted);
    if let Err(error) = runtime_cleanup {
        return Err(crate::error::AppError::internal(format!(
            "Feature was deleted, but runtime cleanup failed: {error}"
        )));
    }
    Ok(Json(SuccessResponse { success: true }))
}

#[utoipa::path(put, path = "/api/features/{id}/title",
    params(("id" = i64, Path,)),
    request_body = UpdateTitleRequest,
    responses((status = 200, body = SuccessResponse)))]
pub async fn update_feature_title_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateTitleRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    let _title_update = lock_title_updates(id).await;
    service::update_title_manually(&state.write_pool, id, &body.title).await?;
    broadcast_title_update(&state, id, &body.title).await;
    Ok(Json(SuccessResponse { success: true }))
}

/// Mirror the envelopes that `auto_name` emits so the frontend treats manual
/// and auto-naming the same way.
async fn broadcast_title_update(state: &AppState, feature_id: i64, title: &str) {
    for sender in state.ws_feature_senders.get_senders(feature_id).await {
        send_feature_renamed_envelope(&sender, feature_id, title);
        send_feature_updated_envelope(&sender, feature_id, &["title"]);
    }
}

#[utoipa::path(put, path = "/api/features/{id}/status",
    params(("id" = i64, Path,)),
    request_body = UpdateStatusRequest,
    responses((status = 200, body = SuccessResponse)))]
pub async fn update_feature_status_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateStatusRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    // Hold the cleanup slot until the active status is persisted. A timed-out
    // destructive step must leave the conversation archived and its plan intact.
    let _cleanup_guard = if matches!(body.status, FeatureStatus::Archived) {
        None
    } else {
        Some(super::archive_cleanup::runner::abandon(&state, id).await?)
    };
    let paused_schedule_ids = service::update_status(&state.write_pool, id, body.status).await?;
    crate::domain::schedules::service::announce_changed(&state, &paused_schedule_ids);
    if matches!(body.status, FeatureStatus::Archived) {
        state.plugin_tab_presence.release_features(&[id]);
        crate::domain::workflow::worktree::cancel_setups(&state.worktree_setup_runs, &[id]).await;
    }
    // Archive/unarchive changes which features the sidebar shows.
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Updated);
    Ok(Json(SuccessResponse { success: true }))
}

#[utoipa::path(put, path = "/api/features/{id}/label",
    params(("id" = i64, Path,)),
    request_body = UpdateLabelRequest,
    responses((status = 200, body = SuccessResponse)))]
pub async fn update_feature_label_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateLabelRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    let normalized = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty());
    service::update_label(&state.write_pool, id, normalized).await?;
    broadcast_label_update(&state, id).await;
    Ok(Json(SuccessResponse { success: true }))
}

#[utoipa::path(put, path = "/api/features/{id}/pin",
    params(("id" = i64, Path,)),
    request_body = UpdatePinnedRequest,
    responses((status = 200, body = SuccessResponse)))]
pub async fn update_feature_pinned_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<UpdatePinnedRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    service::set_pinned(&state.write_pool, id, body.pinned).await?;
    // Pinning moves a conversation into/out of the sidebar "Pinned" section,
    // so every connected client must refetch its feature lists.
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Updated);
    Ok(Json(SuccessResponse { success: true }))
}

#[utoipa::path(get, path = "/api/features/{id}/empty",
    params(("id" = i64, Path,)),
    responses((status = 200, body = IsEmptyResponse)))]
pub async fn is_empty_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<IsEmptyResponse>, AppError> {
    Ok(Json(service::is_empty(&state.read_pool, id).await?))
}

async fn broadcast_label_update(state: &AppState, feature_id: i64) {
    for sender in state.ws_feature_senders.get_senders(feature_id).await {
        send_feature_updated_envelope(&sender, feature_id, &["label"]);
    }
}

#[utoipa::path(get, path = "/api/features/{id}/working-dir",
    params(("id" = i64, Path,), ResolveWorkingDirParams),
    responses((status = 200, body = WorkingDirResponse)))]
pub async fn get_working_dir_handler(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Query(params): Query<ResolveWorkingDirParams>,
) -> Result<Json<WorkingDirResponse>, AppError> {
    Ok(Json(
        service::resolve_working_dir(&state.read_pool, id, params.project_id).await?,
    ))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[schema(as = FeaturesSuccessResponse)]
pub struct SuccessResponse {
    pub success: bool,
}

pub fn features_router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/features",
            get(list_features_handler).post(create_feature_handler),
        )
        .route("/api/features/activity", get(list_feature_activity_handler))
        .route(
            "/api/features/archived-count",
            get(get_archived_feature_count_handler),
        )
        .route("/api/features/labels", get(list_feature_labels_handler))
        .route("/api/features/pinned", get(list_pinned_features_handler))
        .route(
            "/api/features/by-launch-key/{key}",
            get(super::launch_key::get_feature_by_launch_key_handler),
        )
        .route(
            "/api/features/{id}",
            get(get_feature_handler).delete(delete_feature_handler),
        )
        .route(
            "/api/features/{id}/title",
            put(update_feature_title_handler),
        )
        .route(
            "/api/features/{id}/status",
            put(update_feature_status_handler),
        )
        .route(
            "/api/features/{id}/label",
            put(update_feature_label_handler),
        )
        .route("/api/features/{id}/pin", put(update_feature_pinned_handler))
        .route("/api/features/{id}/empty", get(is_empty_handler))
        .route(
            "/api/features/{id}/working-dir",
            get(get_working_dir_handler),
        )
        .route(
            "/api/features/{id}/auto-name",
            post(crate::domain::features::auto_name_route::auto_name_feature_handler),
        )
        .merge(crate::domain::features::pending_gate::pending_gate_routes())
        .merge(crate::domain::features::archive_routes::archive_routes())
        .merge(crate::domain::features::settings_routes::settings_routes())
}
