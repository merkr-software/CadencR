//! The issues a page reads and answers through the user's forge connection
//! (`docs/CUSTOM_TABS.md` §11.3), over `domain::git::forge::issues`.

use axum::extract::{Json, Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, put};
use axum::Router;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};

use super::page_forge::{
    project_forge, ImageQuery, PluginCommentText, PluginForgeImage, RepositoryQuery, Subject,
};
use super::plugin_routes::granted_manifest;
use super::principal::PluginPrincipal;
use crate::domain::git::forge::issues::{self, IssueFilter, IssuesError};
pub use crate::domain::git::forge::issues::{
    Comment as PluginComment, Comments as PluginComments, Issue as PluginIssue,
    IssueDetail as PluginIssueDetail, IssueLabel as PluginIssueLabel, IssuePage as PluginIssuePage,
    IssueState as PluginIssueState, IssueUser as PluginIssueUser,
};
use crate::domain::git::forge::ForgeContext;
use crate::domain::plugins::state::PluginsState;
use crate::error::AppError;
use crate::shared::image_file::image_response;

pub fn issue_router() -> Router<PluginsState> {
    let own = |path: &str| format!("/api/plugin-tabs/self/issues{path}");
    Router::new()
        .route(&own(""), get(plugin_page_issues_handler))
        .route(&own("/{number}"), get(plugin_page_issue_handler))
        .route(
            &own("/{number}/comments"),
            get(plugin_page_issue_comments_handler).post(plugin_page_issue_comment_handler),
        )
        .route(
            &own("/{number}/image"),
            get(plugin_page_issue_image_handler),
        )
        .route(
            &own("/{number}/state"),
            put(plugin_page_issue_state_handler),
        )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum IssueStateFilter {
    #[default]
    Open,
    Closed,
    All,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct IssueListQuery {
    /// The project whose repository is read.
    pub project_id: i64,
    /// `open` when omitted.
    #[serde(default)]
    #[param(inline)]
    pub state: IssueStateFilter,
    /// Words to find in titles and descriptions. Search qualifiers are read
    /// as plain text, so a query never leaves the project's repository.
    pub search: Option<String>,
    /// Only the issues assigned to the connected account.
    #[serde(default)]
    pub assigned_to_me: bool,
    /// Only the issues carrying this label.
    pub label: Option<String>,
    /// The previous page's `next_cursor`, with the same query; 30 issues a
    /// page.
    pub cursor: Option<String>,
    /// The `web_url` of the repository the page means, as the projects list
    /// gave it: 409 `ISSUES_REPOSITORY_CHANGED` when the project's is another.
    pub repository: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginIssueStateChange {
    pub state: PluginIssueState,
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
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Query(query): Query<IssueListQuery>,
) -> Result<Json<PluginIssuePage>, AppError> {
    let filter = IssueFilter {
        state: match query.state {
            IssueStateFilter::Open => Some(PluginIssueState::Open),
            IssueStateFilter::Closed => Some(PluginIssueState::Closed),
            IssueStateFilter::All => None,
        },
        search: query.search.unwrap_or_default(),
        assigned_to_me: query.assigned_to_me,
        label: query.label,
        cursor: query.cursor,
    };
    let repository = RepositoryQuery {
        project_id: query.project_id,
        repository: query.repository,
    };
    let forge = granted(&state, &principal, &repository).await?;
    issues::list(&forge, &filter).await.map(Json).map_err(coded)
}

/// One issue with its description; same errors as the list (plugin token,
/// `issues:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/issues/{number}",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 200, body = PluginIssueDetail))
)]
pub async fn plugin_page_issue_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<Json<PluginIssueDetail>, AppError> {
    let forge = granted(&state, &principal, &query).await?;
    issues::detail(&forge, number)
        .await
        .map(Json)
        .map_err(coded)
}

/// The comments of an issue, oldest first, the 100 latest at most (plugin
/// token, `issues:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/issues/{number}/comments",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 200, body = PluginComments))
)]
pub async fn plugin_page_issue_comments_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<Json<PluginComments>, AppError> {
    let forge = granted(&state, &principal, &query).await?;
    issues::comments(&forge, number)
        .await
        .map(Json)
        .map_err(coded)
}

/// Comment on an issue, as the connected account (plugin token,
/// `issues:write`). 400 `ISSUES_INVALID` for an empty text, 422
/// `ISSUES_REFUSED` with the forge's own words.
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/issues/{number}/comments",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginCommentText,
    responses((status = 200, body = PluginComment))
)]
pub async fn plugin_page_issue_comment_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(comment): Json<PluginCommentText>,
) -> Result<Json<PluginComment>, AppError> {
    let forge = granted(&state, &principal, &query).await?;
    issues::comment(&forge, number, &comment.body)
        .await
        .map(Json)
        .map_err(coded)
}

/// Close or reopen an issue, as the connected account (plugin token,
/// `issues:write`).
#[utoipa::path(
    put,
    path = "/api/plugin-tabs/self/issues/{number}/state",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginIssueStateChange,
    responses((status = 204, description = "Changed"))
)]
pub async fn plugin_page_issue_state_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(change): Json<PluginIssueStateChange>,
) -> Result<StatusCode, AppError> {
    let forge = granted(&state, &principal, &query).await?;
    issues::set_state(&forge, number, change.state)
        .await
        .map_err(coded)?;
    Ok(StatusCode::NO_CONTENT)
}

/// An image of an issue's description or comments (plugin token,
/// `issues:read`), wherever it is hosted: `https:` on a public address, 8 MiB
/// at most, the account's token sent to the forge only. 404
/// `ISSUES_IMAGE_NOT_FOUND` for an address neither holds; else the errors of
/// the list.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/issues/{number}/image",
    params(("number" = u64, Path,), ImageQuery),
    responses((status = 200, body = PluginForgeImage, content_type = "image/*"))
)]
pub async fn plugin_page_issue_image_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<ImageQuery>,
) -> Result<Response, AppError> {
    let forge = granted(&state, &principal, &query.repository()).await?;
    let (bytes, mime) = issues::image(&forge, number, &query.url)
        .await
        .map_err(coded)?;
    image_response(bytes, &mime)
}

async fn granted(
    state: &PluginsState,
    principal: &PluginPrincipal,
    repository: &RepositoryQuery,
) -> Result<ForgeContext, AppError> {
    granted_manifest(state, principal).await?;
    project_forge(state, repository, Subject::Issues).await
}

fn coded(error: IssuesError) -> AppError {
    Subject::Issues.coded(error)
}
