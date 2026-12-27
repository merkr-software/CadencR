//! The pull requests of a project's repository, for custom pages
//! (`docs/CUSTOM_TABS.md` §11.3): what waits for the user, what a review needs
//! to be made without the forge's site, and the writes that end it. GitHub
//! only, with the errors of [`issues`](super::issues).
//!
//! A fork's pull requests are those of the repository it was forked from, as
//! everywhere else in Cadencr.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::github::merge;
use super::issues::{IssueLabel, IssueUser, IssuesError};
use super::merging::{
    validate_merge, MergeChoice, PrMergeResponse, PrMergeStatus, ReviewerDecision,
};
use super::provider::{CiCheck, CiState, ForgeContext, PrState, ReviewState};

mod detail;
mod discussion;
mod files;
mod images;
mod list;
mod node;
mod repository;
mod writes;

pub use discussion::{PullDiscussion, PullReview, PullReviewState, PullThread};
pub use files::{FileStatus, PullFile, PullFileText, PullFiles};
pub use images::avatar;
pub use writes::{LineComment, PullChange, ReviewEvent, ReviewSubmission};

use repository::Resolved;

/// Pull requests per page.
pub const PAGE_SIZE: u32 = 25;

/// Everything here is text other people wrote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPull)]
pub struct Pull {
    pub number: u64,
    pub title: String,
    pub state: PrState,
    pub url: String,
    pub author: Option<IssueUser>,
    pub created_at: String,
    pub updated_at: String,
    pub head_branch: String,
    pub base_branch: String,
    /// The commit the numbers below were read at.
    pub head_sha: String,
    pub additions: u32,
    pub deletions: u32,
    pub changed_files: u32,
    pub comments: u32,
    pub labels: Vec<IssueLabel>,
    pub checks: CiState,
    /// It cannot be merged before conflicts are resolved.
    pub conflicts: bool,
    /// Where it stands with the reviewers the repository's rules ask for.
    pub decision: ReviewState,
    /// People and teams, each with their latest position.
    pub reviewers: Vec<PullReviewer>,
    pub viewer: PullViewer,
    /// Of the connected account's own ones only, among the 50 latest.
    pub unresolved_threads: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullReviewer)]
pub struct PullReviewer {
    pub user: IssueUser,
    pub decision: ReviewerDecision,
}

/// What the pull request is to the connected account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullViewer)]
pub struct PullViewer {
    pub is_author: bool,
    /// Asked by name or through a team.
    pub review_requested: bool,
    /// Its latest submitted review.
    pub review: Option<PullViewerReview>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullViewerReview)]
pub struct PullViewerReview {
    pub state: PullReviewState,
    /// The commit it was made on: another head means new commits since.
    pub head_sha: Option<String>,
    pub submitted_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullPage)]
pub struct PullPage {
    /// The repository read, `owner/name`: the parent's for a fork.
    pub repository: String,
    /// The connected account's login.
    pub viewer: String,
    pub pulls: Vec<Pull>,
    /// As for issues.
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullDetail)]
pub struct PullDetail {
    #[serde(flatten)]
    pub pull: Pull,
    /// The description, in the forge's Markdown.
    pub body_markdown: String,
    /// The tip of the base branch.
    pub base_sha: String,
    /// Whether the connected account may close it or mark it ready.
    pub can_update: bool,
    /// Oldest first, the 100 latest.
    pub commits: Vec<PullCommit>,
    pub commit_count: u32,
    /// Those of the head commit.
    pub check_runs: Vec<CiCheck>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullCommit)]
pub struct PullCommit {
    pub sha: String,
    /// The first line of its message.
    pub title: String,
    pub committed_at: String,
    /// The forge account, else the name in the commit.
    pub author: Option<IssueUser>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schema(as = PluginPullStateFilter)]
pub enum PullStateFilter {
    /// Drafts included.
    #[default]
    Open,
    Merged,
    /// Closed without a merge.
    Closed,
}

pub struct PullFilter {
    pub state: PullStateFilter,
    pub search: String,
    /// Only what involves the connected account: its reviews are asked for, it
    /// is the author, or it reviewed. Open ones, one page.
    pub inbox: bool,
    pub cursor: Option<String>,
}

/// One pull request to act on, in the repository it belongs to.
#[derive(Clone, Copy)]
pub struct PullRef<'a> {
    pub ctx: &'a ForgeContext,
    pub number: u64,
}

pub async fn list(ctx: &ForgeContext, filter: &PullFilter) -> Result<PullPage, IssuesError> {
    list::list(&repository::resolve(ctx).await?.target, filter).await
}

impl PullRef<'_> {
    pub async fn detail(self) -> Result<PullDetail, IssuesError> {
        detail::detail(&self.resolved().await?.target, self.number).await
    }

    pub async fn discussion(self) -> Result<PullDiscussion, IssuesError> {
        discussion::discussion(&self.resolved().await?.target, self.number).await
    }

    /// Page `page` (from 1) of the changed files at `head`, refused once the
    /// pull request has another one; without it, whatever they are now.
    pub async fn files(self, page: u32, head: Option<&str>) -> Result<PullFiles, IssuesError> {
        files::files(&self.resolved().await?.target, self.number, page, head).await
    }

    /// Only what changed between two commits.
    pub async fn files_since(self, since: files::Since<'_>) -> Result<PullFiles, IssuesError> {
        files::compared(&self.resolved().await?.target, since).await
    }

    /// A file of the repository at commit `sha`, for the lines a patch leaves
    /// out.
    pub async fn file_text(self, path: &str, sha: &str) -> Result<PullFileText, IssuesError> {
        files::text(&self.resolved().await?.target, path, sha).await
    }

    pub async fn image(self, source: &str) -> Result<(Vec<u8>, String), IssuesError> {
        images::image(&self.resolved().await?.target, self.number, source).await
    }

    pub async fn merge_status(self) -> Result<PrMergeStatus, IssuesError> {
        Ok(merge::merge_status(&self.resolved().await?.own, self.number).await?)
    }

    /// Merges, arms auto-merge or queues, against the status GitHub gives now
    /// rather than the one the page showed.
    pub async fn merge(self, choice: &MergeChoice) -> Result<PrMergeResponse, IssuesError> {
        let own = self.resolved().await?.own;
        let status = merge::merge_status(&own, self.number).await?;
        let command = validate_merge(&status, choice).map_err(IssuesError::Refused)?;
        Ok(merge::merge(&own, self.number, &command).await?)
    }

    pub async fn cancel_merge(self) -> Result<(), IssuesError> {
        Ok(merge::cancel(&self.resolved().await?.own, self.number).await?)
    }

    pub async fn submit_review(self, review: &ReviewSubmission) -> Result<(), IssuesError> {
        writes::submit_review(&self.resolved().await?.target, self.number, review).await
    }

    pub async fn comment(self, body: &str) -> Result<super::issues::Comment, IssuesError> {
        writes::comment(&self.resolved().await?.target, self.number, body).await
    }

    pub async fn reply(
        self,
        thread: &str,
        body: &str,
    ) -> Result<super::issues::Comment, IssuesError> {
        writes::reply(&self.resolved().await?.target, self.number, thread, body).await
    }

    pub async fn set_resolved(self, thread: &str, resolved: bool) -> Result<(), IssuesError> {
        writes::set_resolved(
            &self.resolved().await?.target,
            self.number,
            thread,
            resolved,
        )
        .await
    }

    pub async fn change(self, change: PullChange) -> Result<(), IssuesError> {
        writes::change_state(&self.resolved().await?.target, self.number, change).await
    }

    async fn resolved(self) -> Result<Resolved, IssuesError> {
        repository::resolve(self.ctx).await
    }
}

pub use files::Since;
