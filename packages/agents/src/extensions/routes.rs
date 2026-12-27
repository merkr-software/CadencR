//! Skill and MCP server endpoints. Every route runs the user's agent CLIs on
//! the host (listing included: `mcp list` health-checks servers), so the whole
//! surface is loopback-only, but for the icons a conversation shows
//! ([`mcp_icons_router`]): a paired device reads the same conversations.
//! At most, they have the CLI list its servers.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;

use super::mcp_icon::get_mcp_icon;
use super::mcp_registry::PAGE_SIZE;
use super::mcp_service;
use super::service::{detached, service, ExtensionHost};
use super::skills_service::{self, SkillAction, SkillFilter};
use super::types::{
    ExtensionClisResponse, McpInstallRequest, McpInventoryResponse, McpRegistryPage,
    McpRegistryServer, McpServerIcons, McpServerRequest, SkillCatalogResponse, SkillRequest,
};
use crate::error::AppError;
use crate::imports::service::project_path;
use crate::state::AgentsState;

const MAX_SKILLS_PAGE: usize = 1000;

#[utoipa::path(
    get,
    path = "/api/agent-extensions/clis",
    responses((status = 200, body = ExtensionClisResponse))
)]
pub async fn list_extension_clis() -> Result<Json<ExtensionClisResponse>, AppError> {
    let hosts = service().hosts().await;
    Ok(Json(ExtensionClisResponse {
        clis: hosts
            .iter()
            .map(ExtensionHost::summary)
            .collect::<Result<_, _>>()?,
    }))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct McpRegistryQuery {
    /// Substring of the registry name.
    #[serde(default)]
    pub q: String,
    pub cursor: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/agent-extensions/mcp/registry",
    params(McpRegistryQuery),
    responses((status = 200, body = McpRegistryPage), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn search_mcp_registry(
    Query(query): Query<McpRegistryQuery>,
) -> Result<Json<McpRegistryPage>, AppError> {
    let page = service()
        .registry
        .search(&query.q, query.cursor.as_deref(), PAGE_SIZE)
        .await?;
    Ok(Json(page))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct McpRegistryServerQuery {
    pub name: String,
}

#[utoipa::path(
    get,
    path = "/api/agent-extensions/mcp/registry/server",
    params(McpRegistryServerQuery),
    responses((status = 200, body = McpRegistryServer), (status = 404, description = "NOT_FOUND"))
)]
pub async fn get_mcp_registry_server(
    Query(query): Query<McpRegistryServerQuery>,
) -> Result<Json<McpRegistryServer>, AppError> {
    let entry = service()
        .registry
        .latest(&query.name)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("{} is not in the MCP Registry", query.name)))?;
    Ok(Json(entry.server))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct McpInventoryQuery {
    /// List every CLI again instead of the cached inventory.
    #[serde(default)]
    pub refresh: bool,
}

#[utoipa::path(
    get,
    path = "/api/agent-extensions/mcp/installed",
    params(McpInventoryQuery),
    responses((status = 200, body = McpInventoryResponse))
)]
pub async fn list_installed_mcp_servers(
    Query(query): Query<McpInventoryQuery>,
) -> Result<Json<McpInventoryResponse>, AppError> {
    Ok(Json(mcp_service::inventory(query.refresh).await))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct McpIconsQuery {
    /// The provider running the conversation.
    pub provider_id: String,
    /// The conversation's project: the CLI lists its servers from there.
    pub project_id: i64,
    /// The server called, as its tools' names spell it.
    pub server_name: String,
}

#[utoipa::path(
    get,
    path = "/api/agent-extensions/mcp/icons",
    params(McpIconsQuery),
    responses((status = 200, body = McpServerIcons))
)]
pub async fn get_mcp_server_icons(
    State(state): State<AgentsState>,
    Query(query): Query<McpIconsQuery>,
) -> Result<Json<McpServerIcons>, AppError> {
    let path = project_path(&state.read_pool, query.project_id).await?;
    let icons = mcp_service::server_icons(&query.provider_id, &path, &query.server_name).await;
    Ok(Json(icons))
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/mcp/install",
    request_body = McpInstallRequest,
    responses(
        (status = 204),
        (status = 400, description = "BAD_REQUEST"),
        (status = 422, description = "EXTENSION_UNSUPPORTED"),
        (status = 502, description = "EXTENSION_CLI_FAILED"),
    )
)]
pub async fn install_mcp_server(
    Json(request): Json<McpInstallRequest>,
) -> Result<StatusCode, AppError> {
    detached(mcp_service::install(request)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/mcp/remove",
    request_body = McpServerRequest,
    responses((status = 204), (status = 422, description = "EXTENSION_UNSUPPORTED"), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn remove_mcp_server(
    Json(request): Json<McpServerRequest>,
) -> Result<StatusCode, AppError> {
    detached(mcp_service::remove(request)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct McpUpdateResponse {
    pub version: String,
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/mcp/update",
    request_body = McpServerRequest,
    responses((status = 200, body = McpUpdateResponse), (status = 422, description = "EXTENSION_UNSUPPORTED"), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn update_mcp_server(
    Json(request): Json<McpServerRequest>,
) -> Result<Json<McpUpdateResponse>, AppError> {
    let version = detached(mcp_service::update(request)).await?;
    Ok(Json(McpUpdateResponse { version }))
}

#[derive(Debug, Clone, Copy, Default, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SkillCatalogFilter {
    #[default]
    All,
    Installed,
    Updates,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct SkillCatalogQuery {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub filter: SkillCatalogFilter,
    #[serde(default)]
    pub offset: usize,
    pub limit: Option<usize>,
    /// Re-read every CLI's marketplaces from their sources first.
    #[serde(default)]
    pub refresh: bool,
}

#[utoipa::path(
    get,
    path = "/api/agent-extensions/skills",
    params(SkillCatalogQuery),
    responses((status = 200, body = SkillCatalogResponse))
)]
pub async fn list_skills(
    Query(query): Query<SkillCatalogQuery>,
) -> Result<Json<SkillCatalogResponse>, AppError> {
    let filter = match query.filter {
        SkillCatalogFilter::All => SkillFilter::All,
        SkillCatalogFilter::Installed => SkillFilter::Installed,
        SkillCatalogFilter::Updates => SkillFilter::Updates,
    };
    let limit = query.limit.unwrap_or(60).min(MAX_SKILLS_PAGE);
    Ok(Json(
        skills_service::catalog(&query.q, filter, query.offset, limit, query.refresh).await,
    ))
}

async fn skill_action(request: SkillRequest, action: SkillAction) -> Result<StatusCode, AppError> {
    detached(skills_service::apply(request, action)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/skills/install",
    request_body = SkillRequest,
    responses((status = 204), (status = 400, description = "BAD_REQUEST"), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn install_skill(Json(request): Json<SkillRequest>) -> Result<StatusCode, AppError> {
    skill_action(request, SkillAction::Install).await
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/skills/remove",
    request_body = SkillRequest,
    responses((status = 204), (status = 422, description = "EXTENSION_UNSUPPORTED"), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn remove_skill(Json(request): Json<SkillRequest>) -> Result<StatusCode, AppError> {
    skill_action(request, SkillAction::Remove).await
}

#[utoipa::path(
    post,
    path = "/api/agent-extensions/skills/update",
    request_body = SkillRequest,
    responses((status = 204), (status = 422, description = "EXTENSION_UNSUPPORTED"), (status = 502, description = "EXTENSION_CLI_FAILED"))
)]
pub async fn update_skill(Json(request): Json<SkillRequest>) -> Result<StatusCode, AppError> {
    skill_action(request, SkillAction::Update).await
}

/// What a conversation needs to draw a server's icon, on every listener.
pub fn mcp_icons_router() -> Router<AgentsState> {
    Router::new()
        .route("/api/agent-extensions/mcp/icons", get(get_mcp_server_icons))
        .route("/api/agent-extensions/mcp/icon", get(get_mcp_icon))
}

pub fn agent_extensions_router() -> Router<AgentsState> {
    Router::new()
        .route("/api/agent-extensions/clis", get(list_extension_clis))
        .route(
            "/api/agent-extensions/mcp/registry",
            get(search_mcp_registry),
        )
        .route(
            "/api/agent-extensions/mcp/registry/server",
            get(get_mcp_registry_server),
        )
        .route(
            "/api/agent-extensions/mcp/installed",
            get(list_installed_mcp_servers),
        )
        .route(
            "/api/agent-extensions/mcp/install",
            post(install_mcp_server),
        )
        .route("/api/agent-extensions/mcp/remove", post(remove_mcp_server))
        .route("/api/agent-extensions/mcp/update", post(update_mcp_server))
        .route("/api/agent-extensions/skills", get(list_skills))
        .route("/api/agent-extensions/skills/install", post(install_skill))
        .route("/api/agent-extensions/skills/remove", post(remove_skill))
        .route("/api/agent-extensions/skills/update", post(update_skill))
}
