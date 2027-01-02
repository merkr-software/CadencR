#![allow(clippy::result_large_err)]

pub mod cors;
pub mod middleware;
pub mod openapi;
mod remote_spa;

use crate::app_socket::ws_handler;
use crate::app_state::AppState;
use crate::domain::agents::claude_code::routes::claude_code_router;
use crate::domain::agents::codex_profiles::routes::codex_router;
use crate::domain::agents::discovery::routes::discovery_router;
use crate::domain::agents::providers::installed::managed::routes::{
    inventory_router as managed_provider_inventory_router,
    lifecycle_router as managed_provider_lifecycle_router,
};
use crate::domain::agents::providers::installed::routes::{
    installed_provider_lifecycle_router, installed_providers_router,
};
use crate::domain::agents::runtime::AgentCatalogResponse;
use crate::domain::agents::state::AgentsState;
use crate::domain::agents::updates::routes::{
    provider_update_actions_router, provider_updates_router,
};
use crate::domain::agents::ResolvedSelection;
use crate::domain::custom_actions::routes::custom_actions_router;
use crate::domain::diff_comments::routes::diff_comments_router;
use crate::domain::editor::document_routes::document_router;
use crate::domain::editor::file_size::EDITOR_REQUEST_BODY_BYTES;
use crate::domain::editor::format::format_router;
use crate::domain::editor::image_routes::image_router;
use crate::domain::editor::mutation_routes::editor_mutation_router;
use crate::domain::editor::routes::editor_router;
use crate::domain::feature_layouts::routes::feature_layouts_router;
use crate::domain::features::recent_routes::recent_routes;
use crate::domain::features::routes::features_router;
use crate::domain::git::routes::git_router;
use crate::domain::goals::routes::goals_router;
use crate::domain::imports::routes::imports_router;
use crate::domain::lsp::lsp_router;
use crate::domain::mcp::control::side_question::side_question_router;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mcp::tools::browser_bridge_config::BrowserBridgeConfig;
use crate::domain::neovim::routes::routes as neovim_routes;
use crate::domain::neovim::ws::ws_routes as neovim_ws_routes;
use crate::domain::plugin_bundles::provider::routes::provider_development_router;
use crate::domain::plugin_bundles::{plugin_bundles_loopback_router, plugin_bundles_router};
use crate::domain::plugin_tabs::{plugin_tabs_loopback_router, plugin_tabs_router};
use crate::domain::ports::routes::ports_router;
use crate::domain::pr_autopilot::routes::pr_autopilots_router;
use crate::domain::projects::clone::CloneCaller;
use crate::domain::projects::routes::projects_router;
use crate::domain::prompt_queue::routes::prompt_queue_router;
use crate::domain::quotas::routes::quotas_router;
use crate::domain::resources::routes::resources_router;
use crate::domain::schedules::routes::schedules_router;
use crate::domain::search::routes::search_routes;
use crate::domain::sessions::routes::sessions_router;
use crate::domain::subagents::routes::subagents_router;
use crate::domain::telemetry::feature_usage_middleware;
use crate::domain::terminal::routes::terminal_router;
use crate::domain::themes::themes_router;
use crate::domain::usage_stats::routes::usage_stats_router;
use crate::domain::workspace::routes::workspace_router;
use crate::domain::ws_session::control_routes::session_control_router;
use crate::domain::ws_session::routes::prompt_commands_router;
use crate::error::AppError;
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::routing::{any, get, put};
use axum::Json;
use axum::Router;
use cadencr_conversations::state::ConversationsContext;
use cadencr_editor::state::EditorState;
use cadencr_plugins::state::PluginsState;
use cadencr_projects::state::ProjectsContext;
use cadencr_schedules::state::SchedulesContext;
use cadencr_terminal::state::TerminalState;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[utoipa::path(
    get,
    path = "/api/agent-catalog",
    params(
        ("cwd" = Option<String>, Query, description = "Workspace path used to discover project-local provider modes"),
        ("load_models" = Option<String>, Query, description = "Explicitly run model discovery for this provider"),
        ("provider" = Option<String>, Query, description = "Provider owning the scoped profile selection"),
        ("profile" = Option<String>, Query, description = "Provider profile to scope the model probe to; defaults to the provider's active profile")
    ),
    responses(
        (status = 200, body = AgentCatalogResponse),
        (status = 400, description = "Unknown provider or requested model discovery failed")
    )
)]
pub async fn get_agent_catalog(
    State(state): State<AppState>,
    Query(query): Query<AgentCatalogQuery>,
) -> Result<Json<AgentCatalogResponse>, AppError> {
    if let Some(id) = query.load_models.as_deref() {
        let adapter = crate::domain::agents::providers::runtime_adapter(id)
            .ok_or_else(|| AppError::BadRequest(format!("Unknown provider: {id}")))?;
        adapter
            .load_models(query.cwd.as_deref())
            .await
            .map_err(|error| AppError::BadRequest(error.to_string()))?;
    }
    let catalog = crate::domain::agents::providers::provider_catalog_live_for_profile(
        &state.read_pool,
        query.cwd.as_deref(),
        query.provider.as_deref().or_else(|| {
            query
                .profile
                .as_ref()
                .map(|_| crate::domain::agents::claude_code::PROVIDER_ID)
        }),
        query.profile.as_deref(),
    )
    .await;
    if catalog.providers.iter().any(|entry| {
        matches!(
            entry.provider.status,
            crate::domain::agents::runtime::ProviderStatus::Available
        )
    }) {
        crate::domain::telemetry::provider_ready();
    }
    Ok(Json(catalog))
}

#[derive(Debug, Deserialize)]
pub struct AgentCatalogQuery {
    load_models: Option<String>,
    cwd: Option<PathBuf>,
    /// Provider owning `profile`; prevents one provider's selection from being
    /// interpreted by every profile-aware adapter.
    provider: Option<String>,
    profile: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AgentProfilesQuery {
    provider: String,
    cwd: Option<PathBuf>,
}

#[utoipa::path(
    get,
    path = "/api/agent-profiles",
    params(
        ("provider" = String, Query, description = "Registered provider id"),
        ("cwd" = Option<String>, Query, description = "Workspace path for project-local profiles")
    ),
    responses(
        (status = 200, body = crate::domain::agents::runtime::ProviderProfilesResponse),
        (status = 404, description = "Provider or profile capability not found")
    )
)]
pub async fn get_agent_profiles(
    State(_state): State<AppState>,
    Query(query): Query<AgentProfilesQuery>,
) -> Result<Json<crate::domain::agents::runtime::ProviderProfilesResponse>, AppError> {
    let adapter = crate::domain::agents::providers::runtime_adapter(&query.provider)
        .ok_or_else(|| AppError::NotFound(format!("provider '{}' not found", query.provider)))?;
    let catalog = adapter
        .profile_catalog(query.cwd.as_deref())
        .await
        .map_err(crate::domain::agents::profile_selection_error)?
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "provider '{}' does not expose profiles",
                query.provider
            ))
        })?;
    Ok(Json(catalog))
}

#[derive(Debug, Deserialize)]
pub struct AgentSelectionQuery {
    /// Without it the workspace selection (what a new conversation starts on)
    /// is resolved; with it, that feature's.
    feature_id: Option<i64>,
    cwd: Option<PathBuf>,
    profile: Option<String>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct AgentSelectionResponse {
    /// Keyed by agent type (`session`, `auto_name`).
    pub selections: std::collections::HashMap<String, ResolvedSelection>,
}

/// `auto_name` only exists at workspace level, so a feature scope never reports it.
fn agent_types_for_scope(feature_id: Option<i64>) -> Vec<String> {
    if feature_id.is_none() {
        return vec!["session".to_string(), "auto_name".to_string()];
    }
    vec!["session".to_string()]
}

#[utoipa::path(
    get,
    path = "/api/agent-runtime/selection",
    params(
        ("feature_id" = Option<i64>, Query, description = "Resolve at feature scope instead of the workspace"),
        ("cwd" = Option<String>, Query, description = "Workspace path used to scope the model catalog lookup"),
        ("profile" = Option<String>, Query, description = "Claude Code profile to scope the model lookup to")
    ),
    responses(
        (status = 200, body = AgentSelectionResponse),
        (status = 400, description = "No model is available for the resolved provider"),
        (status = 422, description = "A settings level could not be read (code SETTINGS_READ_FAILED)")
    )
)]
pub async fn get_agent_selection(
    State(state): State<AppState>,
    Query(query): Query<AgentSelectionQuery>,
) -> Result<Json<AgentSelectionResponse>, AppError> {
    let mut selections = std::collections::HashMap::new();
    for agent_type in agent_types_for_scope(query.feature_id) {
        let selection = crate::domain::agents::resolve_selection(
            &state.read_pool,
            query.cwd.as_deref(),
            &agent_type,
            query.feature_id,
            query.profile.as_deref(),
        )
        .await?;
        selections.insert(agent_type, selection);
    }
    Ok(Json(AgentSelectionResponse { selections }))
}

#[derive(Debug, Deserialize)]
pub struct BrowserBridgeRegistrationRequest {
    url: String,
    token: String,
}

#[derive(Debug, Serialize)]
pub struct BrowserBridgeRegistrationResponse {
    ok: bool,
}

pub async fn register_browser_bridge(
    State(state): State<AppState>,
    Json(body): Json<BrowserBridgeRegistrationRequest>,
) -> Result<Json<BrowserBridgeRegistrationResponse>, AppError> {
    let config = validate_browser_bridge(body)?;
    state
        .mcp
        .browser
        .register(config)
        .map_err(|error| AppError::internal(error))?;
    // Archives made while no desktop was connected still have tabs to close.
    crate::domain::features::archive_cleanup::runner::resume_browser_steps(
        &state.projects_context(),
    );
    Ok(Json(BrowserBridgeRegistrationResponse { ok: true }))
}

fn validate_browser_bridge(
    body: BrowserBridgeRegistrationRequest,
) -> Result<BrowserBridgeConfig, AppError> {
    BrowserBridgeConfig::from_raw(&body.url, &body.token).map_err(AppError::BadRequest)
}

/// The agents domain's routes on both listeners.
fn agents_routes() -> Router<AgentsState> {
    Router::new()
        .merge(claude_code_router())
        .merge(discovery_router())
        .merge(provider_updates_router())
        .merge(installed_providers_router())
        .merge(imports_router())
        .merge(crate::domain::agents::extensions::routes::mcp_icons_router())
        .merge(subagents_router())
        .merge(codex_router())
        .merge(crate::domain::agents::orchestration_skills::routes::virtual_skills_router())
}

/// Installing, updating and extending providers runs programs on this machine:
/// loopback only.
fn agents_loopback_routes() -> Router<AgentsState> {
    Router::new()
        .merge(installed_provider_lifecycle_router())
        .merge(managed_provider_inventory_router())
        .merge(managed_provider_lifecycle_router())
        .merge(provider_update_actions_router())
        .merge(crate::domain::agents::extensions::routes::agent_extensions_router())
}

/// The projects domain's routes on both listeners; `caller` says which one.
fn projects_routes(caller: CloneCaller) -> Router<ProjectsContext> {
    Router::new()
        .merge(crate::domain::workflow::worktree_lifecycle::routes::router())
        .merge(workspace_router())
        .merge(projects_router())
        .merge(crate::domain::projects::clone::routes::router(caller))
        .merge(features_router())
        .merge(recent_routes())
        .merge(search_routes())
        .merge(feature_layouts_router())
        .merge(diff_comments_router())
        .merge(custom_actions_router())
}

/// Publishing a plugin from its project uses this machine's credentials:
/// loopback only.
fn projects_loopback_routes() -> Router<ProjectsContext> {
    Router::new()
        .merge(crate::domain::projects::publication_package::router())
        .merge(crate::domain::projects::publication_release::router())
}

/// The routes of the conversations domain, with the state it owns.
fn conversations_routes() -> Router<ConversationsContext> {
    Router::new()
        .merge(crate::domain::ws_session::auto_name::routes::auto_name_router())
        .merge(crate::domain::pull_request_text::pull_request_text_router())
        .merge(prompt_queue_router())
        .merge(crate::domain::ui_asks::routes::ui_asks_router())
        .merge(crate::domain::visual_artifacts::routes::visuals_router())
        .merge(crate::domain::conversation_objects::routes::conversation_objects_router())
        .merge(crate::domain::forge_conversations::routes::forge_conversations_router())
        .merge(sessions_router())
        .merge(goals_router())
        .merge(usage_stats_router())
        .merge(prompt_commands_router())
        .merge(session_control_router())
        // Raw bytes for off-loaded message payloads (screenshots, pasted
        // images). Outside the OpenAPI surface like the other byte routes.
        .merge(crate::domain::blobs::routes::routes())
}

/// The plugins domain's routes on both listeners.
fn plugins_routes() -> Router<PluginsState> {
    Router::new()
        .merge(themes_router())
        .merge(crate::domain::marketplace::trust::router())
        .merge(crate::domain::marketplace::media::routes::router())
        .merge(plugin_tabs_router())
        .merge(crate::domain::plugin_tabs::managed::routes::router())
        .merge(plugin_bundles_router())
}

/// Building plugins here, custom tab grants, plugin-token routes and the
/// plugin socket: a desktop feature, never on the remote listener.
fn plugins_loopback_routes() -> Router<PluginsState> {
    Router::new()
        .merge(provider_development_router())
        .merge(plugin_tabs_loopback_router())
        .merge(plugin_bundles_loopback_router())
}

/// The schedules domain's routes: schedules, the usage limits a schedule waits
/// out, and the pull requests agents look after.
fn schedules_routes() -> Router<SchedulesContext> {
    schedules_router()
        .merge(quotas_router())
        .merge(pr_autopilots_router())
}

/// The editor domain's routes: files, and the language servers reading them.
/// Saving and formatting carry a whole buffer.
fn editor_routes() -> Router<EditorState> {
    Router::new()
        .merge(editor_router().layer(DefaultBodyLimit::max(EDITOR_REQUEST_BODY_BYTES)))
        .merge(format_router().layer(DefaultBodyLimit::max(EDITOR_REQUEST_BODY_BYTES)))
        .merge(image_router())
        .merge(document_router())
        .merge(editor_mutation_router())
        .merge(lsp_router())
}

/// The terminal domain's routes: terminals, the built-in Neovim, and what the
/// processes of each conversation hold (ports, CPU, memory).
fn terminal_routes() -> Router<TerminalState> {
    Router::new()
        .merge(terminal_router())
        .merge(neovim_routes())
        .merge(neovim_ws_routes())
        .merge(ports_router())
        .merge(resources_router())
}

/// The MCP domain's routes on both listeners: the gates waiting for an answer,
/// side questions, and the conversations followed on other machines. The
/// control routes of agents' MCP servers are on the loopback listener only,
/// those a paired machine calls on the remote one only.
fn mcp_routes() -> Router<McpControlContext> {
    Router::new()
        .merge(crate::domain::mcp::control::gate_routes::pending_gate_routes())
        .merge(side_question_router())
        .merge(crate::domain::mcp::control::mesh_follow::api_router())
}

/// The shared API surface (every sub-router + `/ws` + agent catalog), with no
/// auth layer or state applied. Both the loopback router and the remote router
/// build on this so the 17-router merge lives in exactly one place; each adds
/// its own middleware stack (the loopback and remote auth postures differ).
pub fn build_api_routes(state: &AppState, caller: CloneCaller) -> Router<AppState> {
    Router::new()
        .merge(openapi::routes())
        .merge(git_router().with_state(state.git.clone()))
        .merge(agents_routes().with_state(state.agents.clone()))
        .merge(projects_routes(caller).with_state(state.projects_context()))
        .merge(conversations_routes().with_state(state.conversations_context()))
        .merge(crate::domain::telemetry::routes::router())
        .merge(schedules_routes().with_state(state.schedules_context()))
        .merge(terminal_routes().with_state(state.terminal.clone()))
        .merge(editor_routes().with_state(state.editor.clone()))
        .merge(crate::domain::maintenance::routes::routes())
        .merge(plugins_routes().with_state(state.plugins.clone()))
        // VAPID public key — shared, so the frontend can fetch it on either
        // listener. Subscription management (device-keyed) is remote-only and
        // merged separately in `build_remote_router`.
        .merge(crate::domain::push::routes::vapid_key_router())
        .merge(crate::domain::mesh::routes::mesh_router().with_state(state.mesh_context()))
        .merge(crate::domain::mesh::link_routes::shared_router().with_state(state.mesh_context()))
        .merge(mcp_routes().with_state(state.mcp_control_context()))
        .route("/ws", get(ws_handler))
        .route("/api/agent-catalog", get(get_agent_catalog))
        .route("/api/agent-profiles", get(get_agent_profiles))
        .route("/api/agent-runtime/selection", get(get_agent_selection))
}

/// Every route of the loopback listener, before its layers and state.
pub(crate) fn build_loopback_routes(state: &AppState) -> Router<AppState> {
    build_api_routes(state, CloneCaller::Local)
        .route("/api/browser-bridge", put(register_browser_bridge))
        .merge(
            crate::domain::restart_continuations::loopback_router()
                .with_state(state.conversations_context()),
        )
        .merge(agents_loopback_routes().with_state(state.agents.clone()))
        .merge(projects_loopback_routes().with_state(state.projects_context()))
        .merge(
            crate::domain::mcp::control::control_router().with_state(state.mcp_control_context()),
        )
        .merge(crate::domain::remote::loopback_router().with_state(state.mesh_context()))
        .merge(crate::domain::mesh::link_routes::loopback_router().with_state(state.mesh_context()))
        .merge(plugins_loopback_routes().with_state(state.plugins.clone()))
        // The visual sandbox shell: `auth_middleware` lets it through without
        // the token, which an iframe cannot send.
        .merge(crate::domain::visual_frame::loopback_router(
            crate::shared::ws_upgrade::dev_renderer_origins(state.frontend_port),
        ))
}

/// Loopback router for the local Electron renderer. Also hosts the loopback-only
/// remote-access control endpoints (enable/disable/status/pairing-code/revoke),
/// which a remote device can therefore never reach.
pub fn build_router(state: AppState) -> Router {
    // Keep a high-ceiling runaway backstop on loopback too: anyone on this
    // machine can send it upgrades and requests without the token.
    // Credential-bearing requests have an independent allowance so anonymous
    // local traffic cannot starve the renderer.
    let limiter = std::sync::Arc::new(middleware::RateLimiter::default());
    build_loopback_routes(&state)
        .layer(axum::middleware::from_fn(feature_usage_middleware))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            middleware::auth_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            middleware::loopback_rate_limit_middleware,
        ))
        .layer(axum::Extension(limiter))
        .with_state(state)
}

/// Remote router served over TLS on the network listener: the same API, the
/// public `pair` endpoint, and the built SPA as a fallback for client-side
/// routing. Uses device-token auth + an extended `Host` allowlist (via
/// `remote_auth_middleware`), with the `RemoteContext` injected as an extension
/// for the middleware and the handlers that tell the listeners apart.
pub fn build_remote_router(
    state: AppState,
    renderer_dir: &Path,
    context: crate::shared::security::RemoteContext,
) -> Router {
    // A fresh limiter per listener start; bound to the remote router only.
    let limiter = std::sync::Arc::new(middleware::RateLimiter::default());
    build_api_routes(&state, CloneCaller::Remote)
        .merge(crate::domain::remote::public_router().with_state(state.mesh_context()))
        // Machine-to-machine: pairing secret or node token.
        .merge(crate::domain::mesh::remote_routes::router().with_state(state.mesh_context()))
        .merge(
            crate::domain::mcp::control::peer_routes::router()
                .with_state(state.mcp_control_context()),
        )
        // Device-keyed push subscription endpoints: remote-only, since they read
        // the device id injected by `remote_auth_middleware` (loopback has none).
        .merge(crate::domain::push::routes::remote_router())
        // Public like the SPA's static files (non-`/api` paths skip device auth).
        .merge(crate::domain::visual_frame::router())
        // Keep API misses API-shaped. Without this, an authenticated request for
        // a loopback-only or typoed `/api/*` path would fall through to
        // `index.html`, obscuring routing mistakes and weakening the "remote
        // devices cannot reach host-control endpoints" invariant.
        .route("/api/{*path}", any(api_not_found))
        .fallback_service(remote_spa::spa_service(renderer_dir))
        .layer(axum::middleware::from_fn(feature_usage_middleware))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            middleware::remote_auth_middleware,
        ))
        // Pages served by paired machines call this one cross-origin; the
        // preflight is answered before auth (it carries no credential).
        .layer(cors::build_peer_cors_layer(
            state.mesh.node.net().origins.clone(),
        ))
        // Outer to auth so abuse (esp. pairing brute-force) is shed before any
        // DB work. Reads the limiter + `ConnectInfo` injected by the layers/serve
        // below it.
        .layer(axum::middleware::from_fn(middleware::rate_limit_middleware))
        .layer(axum::Extension(limiter))
        .layer(axum::Extension(context))
        // Stamp Cache-Control so an installed PWA always revalidates index.html
        // while content-hashed `/assets/*` cache forever (PWA-update support).
        .layer(axum::middleware::from_fn(
            middleware::cache_control_middleware,
        ))
        .layer(remote_spa::remote_compression_layer())
        // Outermost: stamp CSP + hardening headers on every remote response,
        // including auth/rate-limit short-circuits and static SPA assets.
        .layer(axum::middleware::from_fn_with_state(
            state.mesh.node.net().origins.clone(),
            middleware::remote_security_headers_middleware,
        ))
        .with_state(state)
}

async fn api_not_found() -> Result<(), AppError> {
    Err(AppError::NotFound("api route".into()))
}

#[cfg(test)]
mod tests {
    use super::{validate_browser_bridge, BrowserBridgeRegistrationRequest};

    #[test]
    fn browser_bridge_registration_accepts_loopback_http_url() {
        let config = validate_browser_bridge(BrowserBridgeRegistrationRequest {
            url: "http://127.0.0.1:4000/browser-bridge".to_string(),
            token: "secret".to_string(),
        })
        .expect("valid bridge");

        assert_eq!(config.url, "http://127.0.0.1:4000/browser-bridge");
        assert_eq!(config.token, "secret");
    }

    #[test]
    fn browser_bridge_registration_rejects_remote_urls() {
        let error = validate_browser_bridge(BrowserBridgeRegistrationRequest {
            url: "https://example.com/browser-bridge".to_string(),
            token: "secret".to_string(),
        })
        .expect_err("remote bridge should be rejected");

        assert!(error.to_string().contains("loopback"));
    }

    #[test]
    fn workspace_scope_includes_workspace_only_agent_types() {
        assert_eq!(
            super::agent_types_for_scope(None),
            vec!["session".to_string(), "auto_name".to_string()]
        );
    }

    #[test]
    fn feature_scope_excludes_workspace_only_agent_types() {
        assert_eq!(
            super::agent_types_for_scope(Some(7)),
            vec!["session".to_string()]
        );
    }

    #[tokio::test]
    async fn large_editor_buffers_can_be_saved_and_formatted_without_relaxing_other_apis() {
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use tower::ServiceExt;

        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT 'test', path TEXT NOT NULL)",
        )
            .execute(&pool)
            .await
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects (id, path) VALUES (1, ?)")
            .bind(dir.path().to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let router = super::build_api_routes(&state, super::CloneCaller::Local).with_state(state);
        let content = "large buffer with spacing  \n".repeat(120_000);
        assert!(content.len() > 2 * 1024 * 1024);
        let payload = serde_json::json!({
            "project_id": 1, "file_path": "large.txt", "content": content, "expected_revision": "missing",
            "formatter": "unknown-formatter",
        })
        .to_string();
        let request = |uri: &str| {
            let mut req = Request::post(uri)
                .header("content-type", "application/json")
                .body(Body::from(payload.clone()))
                .unwrap();
            req.extensions_mut()
                .insert(crate::domain::editor::path_resolve::PathAccessScope::User);
            req
        };

        let saved = router
            .clone()
            .oneshot(request("/api/editor/write"))
            .await
            .unwrap();
        assert_eq!(saved.status(), StatusCode::OK);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("large.txt")).unwrap(),
            content
        );

        // Reaching the formatter validation proves its JSON extractor accepted
        // the whole buffer, without requiring a formatter binary in unit tests.
        let formatted = router
            .clone()
            .oneshot(request("/api/editor/format"))
            .await
            .unwrap();
        assert_eq!(formatted.status(), StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(formatted.into_body(), 4096)
            .await
            .unwrap();
        assert!(String::from_utf8_lossy(&body).contains("unknown formatter"));

        let unrelated = router.oneshot(request("/api/projects")).await.unwrap();
        assert_eq!(unrelated.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    /// The desktop's loopback responses go out as they are; the remote
    /// listener's are compressed, Brotli first.
    #[tokio::test]
    async fn only_remote_responses_are_compressed() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let host = format!("127.0.0.1:{}", state.port);
        let request = || {
            Request::get(crate::domain::visual_frame::VISUAL_FRAME_PATH)
                .header("host", &host)
                .header("accept-encoding", "br, gzip")
                .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                    [127, 0, 0, 1],
                    50_000,
                ))))
                .body(Body::empty())
                .unwrap()
        };
        // The visual sandbox shell: public on loopback, and a page large
        // enough to be worth compressing.
        let loopback = super::build_router(state).oneshot(request()).await.unwrap();
        assert!(loopback.headers().get("content-encoding").is_none());
        let body = axum::body::to_bytes(loopback.into_body(), 1 << 20)
            .await
            .unwrap();
        assert!(body.len() > 1024, "{body:?}");

        // A static SPA asset without a build-time copy on the remote
        // listener: compressed as it is served.
        let renderer = super::remote_spa::test_support::renderer(false);
        let compressed =
            super::remote_spa::test_support::get(renderer.path(), "/assets/app.js", "br, gzip")
                .await;
        assert!(
            compressed.status().is_success(),
            "{:?}",
            compressed.status()
        );
        assert_eq!(compressed.headers()["content-encoding"], "br");
    }

    #[tokio::test]
    async fn paired_devices_reach_the_mcp_icons_and_no_other_extension_route() {
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use tower::ServiceExt;

        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let shared = super::build_api_routes(&state, super::CloneCaller::Remote).with_state(state);
        let status = async |path: &str| {
            let uri = format!("/api/agent-extensions/{path}");
            let request = Request::get(uri).body(Body::empty()).unwrap();
            shared.clone().oneshot(request).await.unwrap().status()
        };
        for shown in ["mcp/icon", "mcp/icons"] {
            assert_eq!(status(shown).await, StatusCode::BAD_REQUEST, "{shown}");
        }
        for host_only in [
            "clis",
            "mcp/registry",
            "mcp/installed",
            "mcp/install",
            "skills",
        ] {
            assert_eq!(
                status(host_only).await,
                StatusCode::NOT_FOUND,
                "{host_only}"
            );
        }
    }

    /// Building plugins here and granting tabs their tokens stay on the
    /// desktop: only the listing at `/api/plugin-bundles` is shared.
    #[tokio::test]
    async fn paired_devices_reach_no_loopback_plugin_route() {
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use tower::ServiceExt;

        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let shared = super::build_api_routes(&state, super::CloneCaller::Remote).with_state(state);
        for (path, refusal) in [
            ("/api/plugin-tabs/x/grants", StatusCode::NOT_FOUND),
            ("/api/agents/provider-workspaces", StatusCode::NOT_FOUND),
            ("/api/plugin-bundles", StatusCode::METHOD_NOT_ALLOWED),
        ] {
            let request = Request::post(path).body(Body::empty()).unwrap();
            let status = shared.clone().oneshot(request).await.unwrap().status();
            assert_eq!(status, refusal, "{path}");
        }
    }

    /// What agents' MCP servers call is served to this machine alone; what a
    /// paired machine calls about its conversations, to the remote listener
    /// alone.
    #[tokio::test]
    async fn control_routes_are_loopback_only_and_peer_routes_never_are() {
        use super::remote_spa::test_support::{remote_router, renderer, HOST, PEPPER};
        use crate::domain::mesh::client::NODE_TOKEN_HEADER;
        use crate::domain::mesh::{node_tokens, scopes::NodeScope};
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use tower::ServiceExt;

        let pool = crate::shared::test_db::migrated_pool().await;
        let token = node_tokens::mint(&pool, PEPPER, "peer", &[NodeScope::SessionsSpawn])
            .await
            .unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let loopback = super::build_loopback_routes(&state).with_state(state.clone());
        let renderer = renderer(false);
        let remote = remote_router(state, renderer.path());
        let status = async |router: &axum::Router, path: &str, token: Option<&str>| {
            let mut request = Request::post(path).header("host", HOST);
            if let Some(token) = token {
                request = request.header(NODE_TOKEN_HEADER, token);
            }
            let request = request.body(Body::empty()).unwrap();
            router.clone().oneshot(request).await.unwrap().status()
        };
        // A mounted route wants a JSON body.
        let mounted = StatusCode::UNSUPPORTED_MEDIA_TYPE;
        for control in [
            "/internal/mcp/project/send-message",
            "/internal/mcp/workspace/send-message",
        ] {
            assert_eq!(status(&loopback, control, None).await, mounted, "{control}");
            // The remote listener has only its static files there, for GET.
            let absent = StatusCode::METHOD_NOT_ALLOWED;
            assert_eq!(status(&remote, control, None).await, absent, "{control}");
        }
        let peer = "/api/mesh/sessions/x/messages";
        assert_eq!(status(&remote, peer, Some(&token)).await, mounted);
        assert_eq!(
            status(&remote, peer, None).await,
            StatusCode::UNAUTHORIZED,
            "only a paired machine is let in"
        );
        assert_eq!(status(&loopback, peer, None).await, StatusCode::NOT_FOUND);
    }
}

#[cfg(test)]
mod visual_frame_tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum::response::Response;
    use axum::Router;
    use tower::ServiceExt;

    use crate::domain::visual_frame::VISUAL_FRAME_PATH;

    async fn get_frame(router: Router, host: &str) -> Response {
        router
            .oneshot(
                Request::get(VISUAL_FRAME_PATH)
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn loopback_router_serves_the_shell_without_the_launch_token() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let host = format!("127.0.0.1:{}", state.port);
        let peer = std::net::SocketAddr::from(([127, 0, 0, 1], 40_000));
        let frontend_port = state.frontend_port;
        let router =
            super::build_router(state).layer(axum::Extension(axum::extract::ConnectInfo(peer)));

        let frame = get_frame(router.clone(), &host).await;
        assert_eq!(frame.status(), StatusCode::OK);
        let csp = frame.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("frame-ancestors 'self' file:"));
        assert_eq!(
            csp.contains(&format!("http://127.0.0.1:{frontend_port}")),
            cfg!(debug_assertions)
        );

        // The DNS-rebinding Host check still guards it.
        let rebound = get_frame(router.clone(), "attacker.example").await;
        assert_eq!(rebound.status(), StatusCode::MISDIRECTED_REQUEST);

        // Everything else on loopback still demands the token.
        let api = router
            .oneshot(
                Request::get("/api/projects")
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api.status(), StatusCode::UNAUTHORIZED);
    }
}
