//! Results of reading Git status. File rows borrow the command output;
//! a summary can outlive it and be shared across a checkout's subscriptions.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Index/worktree state for one file. Comparison-only rows use
/// `NotApplicable`; working-tree rows use one of the remaining variants.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileStageState {
    #[default]
    NotApplicable,
    Untracked,
    Unstaged,
    Staged,
    Both,
    Conflicted,
}

impl FileStageState {
    pub fn from_xy(index: char, worktree: char) -> Self {
        match (index != '.', worktree != '.') {
            (true, true) => Self::Both,
            (true, false) => Self::Staged,
            (false, true) | (false, false) => Self::Unstaged,
        }
    }

    #[allow(dead_code)] // Retained for consumers merging independently decoded sides.
    pub fn merge(self, other: Self) -> Self {
        match (self, other) {
            (Self::Conflicted, _) | (_, Self::Conflicted) => Self::Conflicted,
            (Self::Both, _)
            | (_, Self::Both)
            | (Self::Staged, Self::Unstaged)
            | (Self::Unstaged, Self::Staged) => Self::Both,
            (Self::NotApplicable, state) | (state, Self::NotApplicable) => state,
            (Self::Untracked, state) | (state, Self::Untracked) if state != Self::Untracked => {
                Self::Both
            }
            (state, _) => state,
        }
    }

    pub fn is_staged(self) -> bool {
        matches!(self, Self::Staged | Self::Both | Self::Conflicted)
    }

    pub fn legacy_status(self) -> &'static str {
        match self {
            Self::Untracked => "untracked",
            Self::Staged => "staged",
            Self::Both | Self::Conflicted => "both",
            Self::NotApplicable | Self::Unstaged => "unstaged",
        }
    }
}

/// Porcelain-v2 unmerged `XY` state. Variant names preserve Git's canonical
/// seven conflict combinations while the wire values remain lowercase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ConflictKind {
    Dd,
    Au,
    Ud,
    Ua,
    Du,
    Aa,
    Uu,
}

/// A changed path, with the original name and score for a rename or copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusEntry<'a> {
    pub path: &'a str,
    pub old_path: Option<&'a str>,
    pub status_code: &'a str,
    pub change_kind: &'static str,
    pub stage_state: FileStageState,
    pub conflict_kind: Option<ConflictKind>,
}

impl<'a> StatusEntry<'a> {
    pub fn untracked(path: &'a str) -> Self {
        Self {
            path,
            old_path: None,
            status_code: "A",
            change_kind: "untracked",
            stage_state: FileStageState::Untracked,
            conflict_kind: None,
        }
    }
}

/// Branch headers and counts for a live status snapshot.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ParsedPorcelain {
    pub current_branch: String,
    /// `branch.ab` ahead — `0` when there's no upstream configured. **Only
    /// meaningful when `upstream` is present**; without an upstream, git
    /// omits `branch.ab` and the ahead-of-remote count must be derived
    /// another way.
    pub ahead: u32,
    pub behind: u32,
    /// Exact ref from `# branch.upstream <ref>`, when configured. Keeping the
    /// value lets the status hot path select an incoming upstream without
    /// rediscovering data Git already returned.
    pub upstream: Option<String>,
    /// Git printed `branch.ab`: the upstream exists, so `ahead` / `behind`
    /// are real counts. False without an upstream and for a `[gone]` one,
    /// whose header Git still prints after the remote branch was deleted.
    pub upstream_tracked: bool,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub untracked_count: u32,
    pub conflict_count: u32,
}

impl ParsedPorcelain {
    /// The upstream whose divergence `branch.ab` reported, or `None` when
    /// there is none or it is gone.
    pub fn tracked_upstream(&self) -> Option<&str> {
        self.upstream.as_deref().filter(|_| self.upstream_tracked)
    }
}
