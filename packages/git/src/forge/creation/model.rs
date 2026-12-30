//! The words of opening a proposal: what the app asks for, what it answers,
//! and what each forge is told.

use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::forge::provider::PrSummary;

/// A proposal to open, in the vocabulary of the forges: bare branch names.
#[derive(Debug, Clone)]
pub struct NewPr {
    pub source_branch: String,
    pub target_branch: String,
    pub title: String,
    pub body_markdown: String,
    pub draft: bool,
}

/// Where a proposal of this repository opens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreationBase {
    /// Full name of the repository that receives it.
    pub repository: String,
    /// The repository this one was forked from.
    pub fork_of: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct PrCreationParams {
    pub feature_id: i64,
    /// The branch to propose the changes to; the conversation's own target
    /// when absent.
    #[serde(default)]
    pub target_branch: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct PrFollowUpParams {
    pub feature_id: i64,
    /// Last commit of the branch's merged proposal, as the forge gave it.
    pub proposed_sha: String,
}

/// What the branch gained since its proposal was merged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrFollowUp {
    /// Commits a new proposal would show. Zero when that is unknown.
    pub commit_count: u32,
}

/// Where the branch stands on the remote. A proposal shows what the remote
/// has, so anything missing there has to be pushed first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PrPushState {
    /// The remote has never seen this branch.
    NotPushed,
    /// Local commits the remote does not have.
    Ahead,
    /// Local commits the remote does not have, and remote ones missing here.
    Diverged,
    Pushed,
}

/// Everything the creation form can say without asking the forge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrCreationPlan {
    pub feature_id: i64,
    pub head_branch: String,
    /// The commit the form was filled from. Sent back with the request, so a
    /// branch that moved in between is never proposed unseen.
    pub head_sha: String,
    /// Bare name, as the forge knows it.
    pub target_branch: String,
    /// Branches of the remote a proposal can target, by name.
    pub target_branches: Vec<String>,
    /// Commits of the branch its target does not have.
    pub commit_count: u32,
    pub push_state: PrPushState,
    /// Commits the remote does not have yet.
    pub unpushed_count: u32,
    /// Title and description written from the commit messages, and from the
    /// repository's template when it has one.
    pub suggested_title: String,
    pub suggested_body: String,
    /// Path of the repository's description template.
    pub template_path: Option<String>,
    /// `Pull request` or `Merge request`.
    pub pr_label: String,
    /// The forge's own page for the same thing, when it has one.
    pub compare_url: Option<String>,
}

/// What only the forge knows, read apart from [`PrCreationPlan`] so the form
/// opens without waiting for the network.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrCreationForge {
    pub feature_id: i64,
    /// The branch already has an open proposal: another one is never opened.
    pub existing_pr: Option<PrSummary>,
    /// Repository the proposal opens in, when the forge answered.
    pub repository: Option<String>,
    /// That repository is another one than the conversation's: the branch
    /// lives in a fork.
    pub cross_repository: bool,
    /// The repository this one is a fork of, when proposals stay in the fork.
    pub fork_parent: Option<String>,
    /// No API access until the user connects this forge in Settings.
    pub setup_required: bool,
    /// Why the forge could not be asked.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct PrCreateRequest {
    pub feature_id: i64,
    pub head_branch: String,
    pub head_sha: String,
    pub target_branch: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub draft: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrCreateResponse {
    pub pr: PrSummary,
    /// The branch had an open proposal: `pr` is that one, unchanged.
    pub already_existed: bool,
    /// A draft was asked for and the forge opened a regular proposal.
    pub draft_ignored: bool,
}
