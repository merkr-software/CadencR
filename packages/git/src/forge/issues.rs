//! The issues of a project's repository, for custom pages
//! (`docs/CUSTOM_TABS.md` §11.3), with the account the user connected for
//! pull requests. GitHub only for now: another forge answers
//! [`IssuesError::UnsupportedHost`].

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::auth::{host_configs, resolve_credentials};
use super::provider::{ForgeContext, ForgeError};
use super::{api_base_url, effective_kind};
use crate::error::AppError;
use crate::host::{detect_remote, GitHost, RemoteInfo};
use crate::state::GitState;

mod conversation;
mod github;
mod images;

pub(super) use conversation::{add_comment, comment_text, written, CommentNode, COMMENT_FIELDS};
pub use conversation::{comment, comments, set_state, Comment, Comments};
pub use images::image;
pub(super) use images::written_in;

/// Issues per page.
pub const PAGE_SIZE: u32 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schema(as = PluginIssueState)]
pub enum IssueState {
    Open,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[schema(as = PluginIssueUser)]
pub struct IssueUser {
    pub login: String,
    #[serde(alias = "avatarUrl")]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[schema(as = PluginIssueLabel)]
pub struct IssueLabel {
    pub name: String,
    /// `rrggbb`, as the forge gives it.
    pub color: Option<String>,
}

/// Everything here is text other people wrote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginIssue)]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub state: IssueState,
    pub url: String,
    pub author: Option<IssueUser>,
    pub assignees: Vec<IssueUser>,
    pub labels: Vec<IssueLabel>,
    pub milestone: Option<String>,
    pub comments: u32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginIssueDetail)]
pub struct IssueDetail {
    #[serde(flatten)]
    pub issue: Issue,
    /// The description, in the forge's Markdown.
    pub body_markdown: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginIssuePage)]
pub struct IssuePage {
    /// The repository read, `owner/name`.
    pub repository: String,
    pub issues: Vec<Issue>,
    /// What to pass as `cursor` for the next page of the same query; `None`
    /// at the end.
    pub next_cursor: Option<String>,
}

pub struct IssueFilter {
    /// `None` for both.
    pub state: Option<IssueState>,
    pub search: String,
    pub assigned_to_me: bool,
    pub label: Option<String>,
    /// From the previous page of the same query; `None` for the first.
    pub cursor: Option<String>,
}

#[derive(Debug)]
pub enum IssuesError {
    NoRepository,
    UnsupportedHost(String),
    NotConnected(String),
    /// The forge refused the stored account: expired, revoked, or without
    /// access to this repository.
    Rejected(String),
    NotFound,
    /// Neither the description nor a comment holds such an image.
    ImageNotFound,
    /// The project's repository is not the one the page listed: it is now
    /// `owner/name`.
    RepositoryChanged(String),
    /// The pull request has other commits than the one the page shows.
    HeadChanged,
    BadCursor,
    RateLimited(String),
    Unavailable(String),
    /// The page sent something no forge would take.
    Invalid(String),
    /// The forge understood a write and declined it, in its own words.
    Refused(String),
    /// Not about the forge: the project or the settings could not be read.
    Host(AppError),
}

impl std::fmt::Display for IssuesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoRepository => f.write_str("this project has no `origin` remote"),
            Self::UnsupportedHost(host) => {
                write!(f, "{host} is not supported yet; only GitHub is")
            }
            Self::NotConnected(host) => write!(f, "Connect {host} in Settings → Git first."),
            Self::Rejected(message)
            | Self::RateLimited(message)
            | Self::Unavailable(message)
            | Self::Invalid(message)
            | Self::Refused(message) => f.write_str(message),
            Self::RepositoryChanged(now) => {
                write!(f, "this project's repository is now {now}")
            }
            Self::HeadChanged => f.write_str("new commits were pushed to this pull request"),
            Self::BadCursor => f.write_str("`cursor` is not one this query returned"),
            Self::NotFound => f.write_str("not found in this project's repository"),
            Self::ImageNotFound => f.write_str("no such image is written there"),
            Self::Host(error) => error.fmt(f),
        }
    }
}

impl From<ForgeError> for IssuesError {
    fn from(error: ForgeError) -> Self {
        match error {
            ForgeError::Authentication(message) | ForgeError::Configuration(message) => {
                Self::Rejected(message)
            }
            ForgeError::RateLimited(message) => Self::RateLimited(message),
            ForgeError::Refused(message) => Self::Refused(message),
            ForgeError::Http(message)
            | ForgeError::Response(message)
            | ForgeError::Timeout(message)
            | ForgeError::Unreachable(message) => Self::Unavailable(message),
        }
    }
}

/// The connected forge of the repository at `origin_url`. With `expected` (a [`RemoteInfo::web_base`]), it must still be that
/// repository: the same number is another issue elsewhere.
pub async fn for_repository(
    state: &GitState,
    origin_url: Option<&str>,
    expected: Option<&str>,
) -> Result<ForgeContext, IssuesError> {
    let remote = origin_url
        .and_then(detect_remote)
        .ok_or(IssuesError::NoRepository)?;
    if expected.is_some_and(|expected| expected != remote.web_base) {
        let now = format!("{}/{}", remote.owner, remote.repo);
        return Err(IssuesError::RepositoryChanged(now));
    }
    connect(state, remote).await
}

async fn connect(state: &GitState, remote: RemoteInfo) -> Result<ForgeContext, IssuesError> {
    let configs = host_configs().map_err(IssuesError::Host)?;
    let config = configs.get(&remote.hostname);
    let kind = effective_kind(remote.host, config);
    if kind != GitHost::GitHub {
        return Err(IssuesError::UnsupportedHost(remote.hostname));
    }
    let api_base_url = api_base_url(&remote.hostname, kind, config)?
        .ok_or_else(|| IssuesError::UnsupportedHost(remote.hostname.clone()))?;
    let credentials = resolve_credentials(&state.forge_auth, &remote.hostname, kind, config)
        .await?
        .ok_or_else(|| IssuesError::NotConnected(remote.hostname.clone()))?;
    Ok(ForgeContext {
        remote,
        api_base_url,
        credentials,
        http: state.forge_http.clone(),
    })
}

pub async fn list(ctx: &ForgeContext, filter: &IssueFilter) -> Result<IssuePage, IssuesError> {
    github::list(ctx, filter).await
}

pub async fn detail(ctx: &ForgeContext, number: u64) -> Result<IssueDetail, IssuesError> {
    github::detail(ctx, number).await
}
