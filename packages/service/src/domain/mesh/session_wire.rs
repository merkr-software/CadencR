//! What one machine sends another to hand it a conversation
//! (`POST /api/mesh/sessions`) or to read one there
//! (`POST /api/mesh/sessions/{session_uuid}/read`).

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::placement::PlacementSummary;
use crate::domain::ws_session::protocol::PromptAttachmentPayload;

/// Where the successor works on the receiving machine. Nothing local travels:
/// the branch must be pushed, and the receiver fetches it first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum PeerBranch {
    /// The pushed branch itself, in a worktree of its own on the receiver.
    PushedBranch { branch: String },
    /// A fresh worktree on a new branch forked from the pushed `base`, or
    /// from the project's current HEAD there without one.
    NewWorktree {
        #[serde(default)]
        base: Option<String>,
    },
    /// A new branch in the project's folder there (no worktree), forked from
    /// `base` or its current HEAD, named after the conversation.
    ProjectBranch {
        #[serde(default)]
        base: Option<String>,
    },
    /// The project's folder there, switched to `branch` first.
    OnBranch { branch: String },
    /// The project's main checkout there, without a worktree.
    None,
}

impl PeerBranch {
    /// The pushed branch the receiver fetches, if any.
    pub fn fetched_branch(&self) -> Option<&str> {
        match self {
            Self::PushedBranch { branch } => Some(branch),
            Self::NewWorktree { base } => base.as_deref(),
            Self::ProjectBranch { .. } | Self::OnBranch { .. } | Self::None => None,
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
    /// The conversation handing over, on the calling machine; absent for a
    /// launch the caller queued (then `idempotency_key` is set).
    #[serde(default)]
    pub source_session_uuid: Option<String>,
    /// A queued launch's uuid: a retry with the same key answers with the
    /// conversation the first call created instead of creating another.
    #[serde(default)]
    pub idempotency_key: Option<String>,
    /// Files and images of a queued launch's first prompt. With them, or
    /// with `idempotency_key`, the first prompt is sent as the user's own
    /// message (as the composer sends it) rather than as a brief.
    #[serde(default)]
    pub attachments: Vec<PromptAttachmentPayload>,
    /// Why Auto chose the receiver: kept on the conversation there.
    #[serde(default)]
    pub placement: Option<PlacementSummary>,
}

impl PeerSpawnRequest {
    /// A launch a machine queued for this one, not a session handing over.
    pub fn is_launch(&self) -> bool {
        self.idempotency_key.is_some()
    }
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
        // A caller that predates the optional base still reads the same.
        let new: PeerBranch =
            serde_json::from_str(r#"{"mode":"new_worktree","base":"main"}"#).unwrap();
        assert_eq!(new.fetched_branch(), Some("main"));
        let head: PeerBranch = serde_json::from_str(r#"{"mode":"new_worktree"}"#).unwrap();
        assert_eq!(head.fetched_branch(), None);
        let project: PeerBranch = serde_json::from_str(r#"{"mode":"project_branch"}"#).unwrap();
        assert_eq!(project, PeerBranch::ProjectBranch { base: None });
    }

    #[test]
    fn a_handoff_request_without_the_launch_fields_still_reads() {
        let request: PeerSpawnRequest = serde_json::from_value(serde_json::json!({
            "project_id": 1, "title": null, "initial_message": "brief",
            "branch": {"mode": "none"}, "provider": null, "model": null,
            "thinking_level": null, "permission_mode": null,
            "source_session_uuid": "0190f0a4-7d2c-7a51-8b23-5f0e3c9d1a42"
        }))
        .unwrap();
        assert!(!request.is_launch());
        assert!(request.attachments.is_empty());
    }
}
