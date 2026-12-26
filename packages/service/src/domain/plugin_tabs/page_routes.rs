//! Routes of a custom page (`docs/CUSTOM_TABS.md` §11): its grant (main
//! token), and what it shares with the tabs allowed to: the workspace's
//! projects and the issues of their repositories, through the user's connected
//! forge account (plugin token).
//!
//! A page is granted no conversation. What these routes return names a project,
//! a repository or an issue, never a conversation, and no forge token leaves
//! the service.

use std::collections::BTreeMap;

use axum::extract::{Json, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;
use serde::Serialize;
use utoipa::ToSchema;

use super::enablement;
use super::grants::{GrantRequest, Place};
use super::models::PluginTabGrant;
use super::page_issues::{self, IssueListQuery, IssueQuery, PluginIssueDetail, PluginIssuePage};
use super::plugin_routes::{grant_response, granted_manifest};
use super::policy::Scope;
use super::principal::PluginPrincipal;
use super::registry;
use crate::app_state::AppState;
use crate::domain::git::forge::{effective_kind, host_configs, ForgeHostConfig};
use crate::domain::git::host::{detect_remote, GitHost};
use crate::domain::projects::repository::list_projects;
use crate::error::AppError;

pub fn plugin_page_router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/plugin-tabs/{id}/page-grant",
            post(plugin_tab_create_page_grant_handler),
        )
        .route(
            "/api/plugin-tabs/self/projects",
            get(plugin_page_projects_handler),
        )
        .route(
            "/api/plugin-tabs/self/issues",
            get(plugin_page_issues_handler),
        )
        .route(
            "/api/plugin-tabs/self/issues/{number}",
            get(plugin_page_issue_handler),
        )
}

pub(super) fn not_a_tab(id: &str) -> AppError {
    AppError::coded(
        StatusCode::UNPROCESSABLE_ENTITY,
        "PLUGIN_TAB_IS_PAGE",
        format!("`{id}` is a page; it opens from the sidebar, not in a conversation"),
    )
}

/// Mint a plugin token for the page of `id`. 422 `PLUGIN_TAB_NOT_PAGE` for a
/// plugin that contributes none, 403 `PLUGIN_TAB_DISABLED` unless the page is
/// on, consented and valid.
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/{id}/page-grant",
    params(("id" = String, Path,)),
    responses((status = 200, body = PluginTabGrant))
)]
pub async fn plugin_tab_create_page_grant_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PluginTabGrant>, AppError> {
    let tab = registry::get(&id).await?;
    let (manifest, permissions_hash) = tab.require_valid()?;
    if manifest.page().is_none() {
        return Err(AppError::coded(
            StatusCode::UNPROCESSABLE_ENTITY,
            "PLUGIN_TAB_NOT_PAGE",
            format!("`{id}` contributes no page"),
        ));
    }
    if !enablement::resolve(&state.read_pool, &tab, None)
        .await?
        .effective
    {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "PLUGIN_TAB_DISABLED",
            format!("page `{id}` is not enabled"),
        ));
    }
    let scopes = Scope::parse_all(&manifest.permissions);
    let api_version = manifest.api_version;
    grant_response(
        state.plugin_tab_grants.mint(
            GrantRequest::builder()
                .plugin_id(id)
                .place(Place::Page)
                .scopes(scopes)
                .permissions_hash(permissions_hash)
                .build(),
        ),
        api_version,
    )
}

/// A project as a plugin sees it: no folder path and no conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginPageProject {
    pub id: i64,
    pub name: String,
    /// The repository its `origin` remote names; `None` without one.
    pub repository: Option<PluginPageRepository>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginPageRepository {
    /// Which forge serves it: what the user said in **Settings → Git**, else
    /// what the hostname says (`Other` when it does not).
    pub host: GitHost,
    pub hostname: String,
    /// `owner/name` (nested groups included).
    pub full_name: String,
    pub web_url: String,
}

/// The workspace's projects, most recently active first (plugin token,
/// `projects:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/projects",
    responses((status = 200, body = Vec<PluginPageProject>))
)]
pub async fn plugin_page_projects_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
) -> Result<Json<Vec<PluginPageProject>>, AppError> {
    granted_manifest(&state, &principal).await?;
    let projects = list_projects(&state.read_pool).await?;
    let hosts = host_configs()?;
    Ok(Json(
        projects
            .into_iter()
            .map(|project| PluginPageProject {
                id: project.id,
                name: project.name,
                repository: project
                    .origin_url
                    .as_deref()
                    .and_then(|url| page_repository(url, &hosts)),
            })
            .collect(),
    ))
}

fn page_repository(
    origin_url: &str,
    hosts: &BTreeMap<String, ForgeHostConfig>,
) -> Option<PluginPageRepository> {
    let remote = detect_remote(origin_url)?;
    Some(PluginPageRepository {
        host: effective_kind(remote.host, hosts.get(&remote.hostname)),
        full_name: format!("{}/{}", remote.owner, remote.repo),
        hostname: remote.hostname,
        web_url: remote.web_base,
    })
}

/// One page of the issues of a project's repository, most recently updated
/// first (plugin token, `issues:read`). Read with the account connected in
/// **Settings → Git**. 422 `ISSUES_NO_REPOSITORY` / `ISSUES_UNSUPPORTED_HOST`,
/// 409 `ISSUES_NOT_CONNECTED` / `ISSUES_AUTH_REJECTED` /
/// `ISSUES_REPOSITORY_CHANGED`, 400 `ISSUES_CURSOR_INVALID`, 404
/// `ISSUES_NOT_FOUND`, 429 `ISSUES_RATE_LIMITED`, 502 `ISSUES_UNAVAILABLE`.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/issues",
    params(IssueListQuery),
    responses((status = 200, body = PluginIssuePage))
)]
pub async fn plugin_page_issues_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
    Query(query): Query<IssueListQuery>,
) -> Result<Json<PluginIssuePage>, AppError> {
    granted_manifest(&state, &principal).await?;
    Ok(Json(page_issues::list(&state, query).await?))
}

/// One issue with its description; same errors as the list (plugin token,
/// `issues:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/issues/{number}",
    params(("number" = u64, Path,), IssueQuery),
    responses((status = 200, body = PluginIssueDetail))
)]
pub async fn plugin_page_issue_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<IssueQuery>,
) -> Result<Json<PluginIssueDetail>, AppError> {
    granted_manifest(&state, &principal).await?;
    Ok(Json(page_issues::detail(&state, query, number).await?))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::domain::plugin_tabs::consent;
    use crate::domain::plugin_tabs::test_support::{error_code, pool, write_page, write_tab};

    async fn mint(state: &AppState, id: &str) -> Result<PluginTabGrant, AppError> {
        plugin_tab_create_page_grant_handler(State(state.clone()), Path(id.into()))
            .await
            .map(|Json(grant)| grant)
    }

    /// A GitHub Enterprise host is known only by what the user said of it.
    #[test]
    fn a_repository_says_the_forge_the_user_configured() {
        let url = "git@git.acme.test:tools/app.git";
        let kind = |hosts: &BTreeMap<String, ForgeHostConfig>| {
            page_repository(url, hosts).map(|repository| (repository.host, repository.web_url))
        };
        let web = "https://git.acme.test/tools/app".to_string();
        assert_eq!(kind(&BTreeMap::new()), Some((GitHost::Other, web.clone())));
        let enterprise = ForgeHostConfig {
            kind: GitHost::GitHub,
            api_base_url: Some("https://git.acme.test/api/v3".into()),
            use_cli_auth: false,
            username: None,
        };
        assert_eq!(
            kind(&BTreeMap::from([("git.acme.test".into(), enterprise)])),
            Some((GitHost::GitHub, web))
        );
    }

    #[tokio::test]
    async fn a_page_is_granted_once_it_is_on_for_the_workspace() {
        write_page("tickets");
        write_tab("graph", json!({}));
        let state = AppState::with_pool(pool().await);
        let tab = registry::get("tickets").await.unwrap();
        assert_eq!(
            error_code(&mint(&state, "tickets").await.unwrap_err()),
            "PLUGIN_TAB_DISABLED"
        );
        assert_eq!(
            error_code(&mint(&state, "graph").await.unwrap_err()),
            "PLUGIN_TAB_NOT_PAGE"
        );
        let hash = tab.permissions_hash().unwrap();
        consent::record(&state.write_pool, "tickets", &hash)
            .await
            .unwrap();
        let project = enablement::set(&state.write_pool, &tab, Some(1), Some(true)).await;
        assert_eq!(error_code(&project.unwrap_err()), "PLUGIN_PAGE_IS_GLOBAL");
        enablement::set(&state.write_pool, &tab, None, Some(true))
            .await
            .unwrap();
        let grant = mint(&state, "tickets").await.unwrap();
        assert_eq!(
            grant.scopes,
            ["projects:read", "issues:read", "conversations:prepare"]
        );
        let stored = state.plugin_tab_grants.resolve(&grant.token).unwrap();
        assert_eq!(stored.place, Place::Page);
        assert!(stored.place.require_conversation().is_err());
    }
}
