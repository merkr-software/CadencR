//! What one machine sends another to hand it a conversation
//! (`POST /api/mesh/sessions`) or to read one there
//! (`POST /api/mesh/sessions/{session_uuid}/read`).

use serde::{Deserialize, Serialize};

/// Where the successor works on the receiving machine. Nothing local travels:
/// the branch must be pushed, and the receiver fetches it first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum PeerBranch {
    /// The pushed branch itself, in a worktree of its own on the receiver.
    PushedBranch { branch: String },
    /// A fresh worktree on a new branch forked from the pushed `base`.
    NewWorktree { base: String },
    /// The project's main checkout there, without a worktree.
    None,
}

impl PeerBranch {
    /// The pushed branch the receiver fetches, if any.
    pub fn fetched_branch(&self) -> Option<&str> {
        match self {
            Self::PushedBranch { branch } => Some(branch),
            Self::NewWorktree { base } => Some(base),
            Self::None => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerSpawnRequest {
    /// The project's id on the receiving machine.
    pub project_id: i64,
    pub title: Option<String>,
    /// The brief, sent as the conversation's first message.
    pub initial_message: String,
    pub branch: PeerBranch,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub permission_mode: Option<String>,
    /// Codex's sandbox mode, when the session runs Codex.
    #[serde(default)]
    pub codex_permission_mode: Option<String>,
    /// The conversation handing over, on the calling machine.
    pub source_session_uuid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerSpawnResponse {
    pub feature_id: i64,
    /// The new conversation's cross-machine id: the other machine's client
    /// opens it by this uuid. Absent from a machine that predates it.
    #[serde(default)]
    pub feature_uuid: Option<String>,
    pub session_id: i64,
    /// The new conversation's cross-machine id.
    pub session_uuid: String,
    pub project_id: i64,
    pub project_name: String,
    pub branch: Option<String>,
    pub worktree_path: Option<String>,
    /// The first message could not be delivered; the conversation exists.
    pub dispatch_error: Option<String>,
    /// Delivery was still running when the receiver answered.
    pub dispatch_pending: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branches_are_tagged_by_mode() {
        let pushed: PeerBranch =
            serde_json::from_str(r#"{"mode":"pushed_branch","branch":"feat/x"}"#).unwrap();
        assert_eq!(pushed.fetched_branch(), Some("feat/x"));
        let none: PeerBranch = serde_json::from_str(r#"{"mode":"none"}"#).unwrap();
        assert_eq!(none.fetched_branch(), None);
        assert!(serde_json::from_str::<PeerBranch>(r#"{"mode":"reuse_worktree"}"#).is_err());
    }
}
