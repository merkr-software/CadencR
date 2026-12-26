//! The pull requests a page reads through the user's forge connection
//! (`docs/CUSTOM_TABS.md` §11.3), over `domain::git::forge::pulls`. What a
//! page writes to them is in [`super::page_pull_writes`].

use axum::extract::{Json, Path, Query, State};
use axum::response::Response;
use axum::routing::{get, put};
use axum::Router;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};

use super::page_forge::{project_forge, ImageQuery, PluginForgeImage, RepositoryQuery, Subject};
use super::plugin_routes::granted_manifest;
use super::principal::PluginPrincipal;
use crate::domain::forge_conversations::{self, Finding, FindingStatus, ForgeConversation};
use crate::domain::git::forge::issues::IssuesError;
use crate::domain::git::forge::merging::PrMergeStatus;
use crate::domain::git::forge::pulls::{
    self, PullDetail, PullDiscussion, PullFileText, PullFiles, PullFilter, PullPage, PullRef,
    PullStateFilter, Since,
};
use crate::domain::git::forge::ForgeContext;
use crate::domain::plugins::state::PluginsState;
use crate::error::AppError;
use crate::shared::image_file::image_response;

pub fn pull_read_router() -> Router<PluginsState> {
    let own = |path: &str| format!("/api/plugin-tabs/self{path}");
    Router::new()
        .route(&own("/pulls"), get(plugin_page_pulls_handler))
        .route(&own("/pulls/{number}"), get(plugin_page_pull_handler))
        .route(
            &own("/pulls/{number}/discussion"),
            get(plugin_page_pull_discussion_handler),
        )
        .route(
            &own("/pulls/{number}/files"),
            get(plugin_page_pull_files_handler),
        )
        .route(
            &own("/pulls/{number}/file"),
            get(plugin_page_pull_file_handler),
        )
        .route(
            &own("/pulls/{number}/image"),
            get(plugin_page_pull_image_handler),
        )
        .route(
            &own("/pulls/{number}/findings"),
            get(plugin_page_pull_findings_handler),
        )
        .route(
            &own("/pulls/{number}/findings/{finding_id}"),
            put(plugin_page_pull_finding_handler),
        )
        .route(&own("/avatar"), get(plugin_page_avatar_handler))
        .route(
            &own("/conversations"),
            get(plugin_page_conversations_handler),
        )
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PullListQuery {
    /// The project whose repository is read.
    pub project_id: i64,
    /// As for issues.
    pub repository: Option<String>,
    /// `open` when omitted.
    #[serde(default)]
    #[param(inline)]
    pub state: PullStateFilter,
    /// As for issues.
    pub search: Option<String>,
    /// Only the open ones that involve the connected account: its review is
    /// asked for, it is the author, or it reviewed. One page.
    #[serde(default)]
    pub inbox: bool,
    /// The previous page's `next_cursor`, with the same query. The first page
    /// of open ones starts with those of `inbox`, whatever their age.
    pub cursor: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PullFilesQuery {
    /// The project whose repository is read.
    pub project_id: i64,
    /// As in the list.
    pub repository: Option<String>,
    /// From 1; 100 files a page.
    pub page: Option<u32>,
    /// The `head_sha` on screen. 409 `PULLS_HEAD_CHANGED` when the pull
    /// request has another one by now.
    pub head: Option<String>,
    /// With `head`: only what changed between these two commits, in one page.
    pub since: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PullFileQuery {
    /// The project whose repository is read.
    pub project_id: i64,
    /// As in the list.
    pub repository: Option<String>,
    pub path: String,
    /// The full SHA of a commit.
    pub sha: String,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SubjectsQuery {
    /// The `web_url` of a repository, as the projects list gives it.
    pub repository: String,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct AvatarQuery {
    /// The `avatar_url` of a person.
    pub url: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginFindingChange {
    pub status: FindingStatus,
}

/// One page of the pull requests of a project's repository, most recently
/// updated first (plugin token, `pulls:read`). The errors of issues, under
/// `PULLS_…`.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls",
    params(PullListQuery),
    responses((status = 200, body = PullPage))
)]
pub async fn plugin_page_pulls_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Query(query): Query<PullListQuery>,
) -> Result<Json<PullPage>, AppError> {
    let repository = RepositoryQuery {
        project_id: query.project_id,
        repository: query.repository,
    };
    let filter = PullFilter {
        state: query.state,
        search: query.search.unwrap_or_default(),
        inbox: query.inbox,
        cursor: query.cursor,
    };
    let forge = granted(&state, &principal, &repository).await?;
    pulls::list(&forge, &filter).await.map(Json).map_err(coded)
}

/// One pull request with its description, commits and checks (plugin token,
/// `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 200, body = PullDetail))
)]
pub async fn plugin_page_pull_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<Json<PullDetail>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let read = PullRef { ctx, number }.detail().await;
    read.map(Json).map_err(coded)
}

/// Its comments, reviews and threads on lines (plugin token, `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/discussion",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 200, body = PullDiscussion))
)]
pub async fn plugin_page_pull_discussion_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<Json<PullDiscussion>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let read = PullRef { ctx, number }.discussion().await;
    read.map(Json).map_err(coded)
}

/// The files it changes, with their hunks (plugin token, `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/files",
    params(("number" = u64, Path,), PullFilesQuery),
    responses((status = 200, body = PullFiles))
)]
pub async fn plugin_page_pull_files_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<PullFilesQuery>,
) -> Result<Json<PullFiles>, AppError> {
    let repository = RepositoryQuery {
        project_id: query.project_id,
        repository: query.repository,
    };
    let ctx = &granted(&state, &principal, &repository).await?;
    let pull = PullRef { ctx, number };
    let read = match (&query.since, &query.head) {
        (Some(base), Some(head)) => pull.files_since(Since { base, head }).await,
        (Some(_), None) => Err(IssuesError::Invalid("`since` needs `head`".into())),
        (None, head) => {
            let page = query.page.unwrap_or(1);
            pull.files(page, head.as_deref()).await
        }
    };
    read.map(Json).map_err(coded)
}

/// The text of a file at a commit, for the lines around a hunk (plugin token,
/// `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/file",
    params(("number" = u64, Path,), PullFileQuery),
    responses((status = 200, body = PullFileText))
)]
pub async fn plugin_page_pull_file_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<PullFileQuery>,
) -> Result<Json<PullFileText>, AppError> {
    let repository = RepositoryQuery {
        project_id: query.project_id,
        repository: query.repository,
    };
    let ctx = &granted(&state, &principal, &repository).await?;
    let read = PullRef { ctx, number }
        .file_text(&query.path, &query.sha)
        .await;
    read.map(Json).map_err(coded)
}

/// An image of its description, comments or reviews (plugin token,
/// `pulls:read`), under the rules of an issue's.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/image",
    params(("number" = u64, Path,), ImageQuery),
    responses((status = 200, body = PluginForgeImage, content_type = "image/*"))
)]
pub async fn plugin_page_pull_image_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<ImageQuery>,
) -> Result<Response, AppError> {
    let ctx = &granted(&state, &principal, &query.repository()).await?;
    let (bytes, mime) = PullRef { ctx, number }
        .image(&query.url)
        .await
        .map_err(coded)?;
    image_response(bytes, &mime)
}

/// Whether it can be merged, how, and who approved (plugin token,
/// `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/merge",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 200, body = PrMergeStatus))
)]
pub async fn plugin_page_pull_merge_status_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<Json<PrMergeStatus>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let read = PullRef { ctx, number }.merge_status().await;
    read.map(Json).map_err(coded)
}

/// What agents found while reviewing it, on this computer: none of it is on
/// the forge (plugin token, `pulls:read`).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/pulls/{number}/findings",
    params(("number" = i64, Path,), SubjectsQuery),
    responses((status = 200, body = Vec<Finding>))
)]
pub async fn plugin_page_pull_findings_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<i64>,
    Query(query): Query<SubjectsQuery>,
) -> Result<Json<Vec<Finding>>, AppError> {
    granted_manifest(&state, &principal).await?;
    let found = forge_conversations::findings(&state.read_pool, &query.repository, number).await?;
    Ok(Json(found))
}

/// Say what the user decided about a finding (plugin token, `pulls:read`: it
/// changes nothing on the forge). 404 `PULLS_FINDING_NOT_FOUND`.
#[utoipa::path(
    put,
    path = "/api/plugin-tabs/self/pulls/{number}/findings/{finding_id}",
    params(("number" = i64, Path,), ("finding_id" = i64, Path,)),
    request_body = PluginFindingChange,
    responses((status = 204, description = "Changed"))
)]
pub async fn plugin_page_pull_finding_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path((_number, finding_id)): Path<(i64, i64)>,
    Json(change): Json<PluginFindingChange>,
) -> Result<axum::http::StatusCode, AppError> {
    granted_manifest(&state, &principal).await?;
    forge_conversations::set_finding_status(&state.write_pool, finding_id, change.status).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// The picture of a person on GitHub (plugin token, `issues:read` or
/// `pulls:read`). Only GitHub's avatar host is asked, and only for an account
/// number: 400 `PULLS_INVALID` for another address.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/avatar",
    params(AvatarQuery),
    responses((status = 200, body = PluginForgeImage, content_type = "image/*"))
)]
pub async fn plugin_page_avatar_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Query(query): Query<AvatarQuery>,
) -> Result<Response, AppError> {
    granted_manifest(&state, &principal).await?;
    let (bytes, mime) = pulls::avatar(&query.url).await.map_err(coded)?;
    image_response(bytes, &mime)
}

/// The conversations started about the issues and pull requests of a
/// repository, most recent first (plugin token, `conversations:prepare`):
/// their titles and what they are doing, not what is said in them.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/conversations",
    params(SubjectsQuery),
    responses((status = 200, body = Vec<ForgeConversation>))
)]
pub async fn plugin_page_conversations_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Query(query): Query<SubjectsQuery>,
) -> Result<Json<Vec<ForgeConversation>>, AppError> {
    granted_manifest(&state, &principal).await?;
    let about = forge_conversations::conversations(&state.conversations, &query.repository).await?;
    Ok(Json(about))
}

pub(super) async fn granted(
    state: &PluginsState,
    principal: &PluginPrincipal,
    repository: &RepositoryQuery,
) -> Result<ForgeContext, AppError> {
    granted_manifest(state, principal).await?;
    project_forge(state, repository, Subject::Pulls).await
}

pub(super) fn coded(error: IssuesError) -> AppError {
    Subject::Pulls.coded(error)
}
