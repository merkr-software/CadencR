//! The issues a page reads through the user's forge connection
//! (`docs/CUSTOM_TABS.md` §11.3): the plugin API's shapes and error codes over
//! `domain::git::forge::issues`.

use axum::http::StatusCode;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};

use crate::app_state::AppState;
use crate::domain::git::forge::issues::{self, IssueFilter, IssuesError};
pub use crate::domain::git::forge::issues::{
    Issue as PluginIssue, IssueDetail as PluginIssueDetail, IssueLabel as PluginIssueLabel,
    IssuePage as PluginIssuePage, IssueState as PluginIssueState, IssueUser as PluginIssueUser,
};
use crate::domain::git::forge::ForgeContext;
use crate::domain::projects;
use crate::error::AppError;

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

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct IssueQuery {
    /// The project whose repository is read.
    pub project_id: i64,
    /// As in the list.
    pub repository: Option<String>,
}

pub async fn list(state: &AppState, query: IssueListQuery) -> Result<PluginIssuePage, AppError> {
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
    let forge = project_forge(state, query.project_id, query.repository.as_deref()).await?;
    issues::list(&forge, &filter).await.map_err(coded)
}

pub async fn detail(
    state: &AppState,
    query: IssueQuery,
    number: u64,
) -> Result<PluginIssueDetail, AppError> {
    let forge = project_forge(state, query.project_id, query.repository.as_deref()).await?;
    issues::detail(&forge, number).await.map_err(coded)
}

/// The connected forge of a project's `origin` remote, as its folder names it now.
async fn project_forge(
    state: &AppState,
    project_id: i64,
    expected: Option<&str>,
) -> Result<ForgeContext, AppError> {
    let project = projects::repository::get_project(&state.read_pool, project_id).await?;
    // Stored when it changed, so the project list says the same.
    let origin = projects::origin::origin_now(&state.write_pool, &project).await?;
    let url = origin.as_ref().map(|origin| origin.url.as_str());
    issues::for_repository(&state.git, url, expected)
        .await
        .map_err(coded)
}

fn coded(error: IssuesError) -> AppError {
    let message = error.to_string();
    let (status, code) = match error {
        IssuesError::Host(error) => return error,
        IssuesError::NoRepository => (StatusCode::UNPROCESSABLE_ENTITY, "ISSUES_NO_REPOSITORY"),
        IssuesError::UnsupportedHost(_) => {
            (StatusCode::UNPROCESSABLE_ENTITY, "ISSUES_UNSUPPORTED_HOST")
        }
        IssuesError::NotConnected(_) => (StatusCode::CONFLICT, "ISSUES_NOT_CONNECTED"),
        IssuesError::Rejected(_) => (StatusCode::CONFLICT, "ISSUES_AUTH_REJECTED"),
        IssuesError::NotFound => (StatusCode::NOT_FOUND, "ISSUES_NOT_FOUND"),
        IssuesError::RepositoryChanged(_) => (StatusCode::CONFLICT, "ISSUES_REPOSITORY_CHANGED"),
        IssuesError::BadCursor => (StatusCode::BAD_REQUEST, "ISSUES_CURSOR_INVALID"),
        IssuesError::RateLimited(_) => (StatusCode::TOO_MANY_REQUESTS, "ISSUES_RATE_LIMITED"),
        IssuesError::Unavailable(_) => (StatusCode::BAD_GATEWAY, "ISSUES_UNAVAILABLE"),
    };
    AppError::coded(status, code, message)
}
