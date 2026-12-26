//! Host API for plugins of several parts being built here, main token only.
//! Handler names carry a `plugin_bundle_` prefix: they are global operationIds.

use axum::extract::{Json, Path, State};
use axum::routing::{get, post};
use axum::Router;

use super::models::{CreatePluginBundleRequest, PluginBundleSummary, PluginBundleWorkspace};
use super::{authoring, members, summary};
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::plugin_tabs::PluginTabChangedEvent;
use crate::domain::plugins::state::PluginsState;
use crate::error::AppError;
use crate::shared::discard::IgnoreClosed;

pub fn plugin_bundles_router() -> Router<PluginsState> {
    Router::new()
        .route("/api/plugin-bundles", get(plugin_bundle_list_handler))
        .route(
            "/api/plugin-bundles/{id}/workspace",
            post(plugin_bundle_workspace_handler),
        )
}

/// Creating a plugin may register a program this machine runs as an agent, so
/// it is never on the remote listener (like `provider-workspaces`).
pub fn plugin_bundles_loopback_router() -> Router<PluginsState> {
    Router::new()
        .route("/api/plugin-bundles", post(plugin_bundle_create_handler))
        .route(
            "/api/plugin-bundles/{id}/providers/{provider_id}",
            post(plugin_bundle_register_provider_handler),
        )
}

/// Every plugin of several parts being built on this machine, valid or not.
#[utoipa::path(
    get,
    path = "/api/plugin-bundles",
    responses((status = 200, body = Vec<PluginBundleSummary>))
)]
pub async fn plugin_bundle_list_handler(
    State(state): State<PluginsState>,
) -> Result<Json<Vec<PluginBundleSummary>>, AppError> {
    Ok(Json(summary::list(&state.read_pool).await?))
}

/// Create a plugin's folder, parts, project and conversation, turn its tab and
/// page on and register its provider. 409 `PLUGIN_BUNDLE_SETUP_FAILED` when the
/// folder exists but something after it failed: `…/workspace` retries.
#[utoipa::path(
    post,
    path = "/api/plugin-bundles",
    request_body = CreatePluginBundleRequest,
    responses((status = 200, body = PluginBundleWorkspace))
)]
pub async fn plugin_bundle_create_handler(
    State(state): State<PluginsState>,
    Json(body): Json<CreatePluginBundleRequest>,
) -> Result<Json<PluginBundleWorkspace>, AppError> {
    let created = authoring::create(&state.write_pool, body).await?;
    announce(&state, &created);
    Ok(Json(created))
}

/// The plugin's project and conversation, created if missing. Idempotent; also
/// the retry of a `PLUGIN_BUNDLE_SETUP_FAILED` creation.
#[utoipa::path(
    post,
    path = "/api/plugin-bundles/{id}/workspace",
    params(("id" = String, Path,)),
    responses((status = 200, body = PluginBundleWorkspace))
)]
pub async fn plugin_bundle_workspace_handler(
    State(state): State<PluginsState>,
    Path(id): Path<String>,
) -> Result<Json<PluginBundleWorkspace>, AppError> {
    let opened = authoring::open(&state.write_pool, &id).await?;
    announce(&state, &opened);
    Ok(Json(opened))
}

/// Make a provider part one of this machine's agent providers. It answers after
/// the next start. 409 `PROVIDER_ALREADY_INSTALLED` when its id is taken.
#[utoipa::path(
    post,
    path = "/api/plugin-bundles/{id}/providers/{provider_id}",
    params(("id" = String, Path,), ("provider_id" = String, Path,)),
    responses((status = 200, body = PluginBundleSummary))
)]
pub async fn plugin_bundle_register_provider_handler(
    State(state): State<PluginsState>,
    Path((id, provider_id)): Path<(String, String)>,
) -> Result<Json<PluginBundleSummary>, AppError> {
    authoring::register_provider(&id, &provider_id).await?;
    changed(&state, &id);
    let bundle = members::get(&members::bundles_dir(), &id)?;
    Ok(Json(summary::of(&state.read_pool, bundle).await?))
}

fn announce(state: &PluginsState, workspace: &PluginBundleWorkspace) {
    state.projects.feature_events_tx.emit(
        workspace.feature_id,
        Some(workspace.project_id),
        FeatureEventAction::Created,
    );
    changed(state, &workspace.bundle_id);
}

fn changed(state: &PluginsState, id: &str) {
    state
        .tab_events_tx
        .send(PluginTabChangedEvent::plugin(id))
        .ignore_closed();
}
