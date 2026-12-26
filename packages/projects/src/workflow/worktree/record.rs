//! What a worktree's provisioning records and tells the client: the branch it
//! is being made on, then the worktree itself once it is there.

use sqlx::SqlitePool;

use super::envelope::{send_envelope, WsSender};
use super::setup_run::SETUP_RUN_SETTING;
use crate::features::repository::upsert_feature_setting;

/// The branch a new worktree was forked from. Kept apart from `target_branch`,
/// which the user can change afterwards.
const FORKED_FROM_SETTING: &str = "worktree_forked_from";

/// How the conversation that made its worktree did so. One that only shares
/// the worktree, as a fork does, must not record them as its own: its setup
/// step is `ready`.
pub const WORKTREE_ORIGIN_SETTINGS: [&str; 4] = [
    FORKED_FROM_SETTING,
    SETUP_RUN_SETTING,
    "worktree_setup_error",
    "worktree_setup_log",
];

/// The setup step a newly recorded worktree starts at.
#[derive(Clone, Copy)]
pub(super) enum InitialSetupStep {
    /// Its own worktree: the setup commands run next.
    Created,
    /// A worktree shared with the feature that set it up.
    Ready,
}

/// The worktree about to be made, as far as it is known.
pub(super) struct WorktreeToMake<'a> {
    pub branch: &'a str,
    pub path: Option<&'a str>,
    /// The branch it forks from, when one was picked.
    pub base: Option<&'a str>,
    /// It attaches to a branch that exists: it forks from nothing.
    pub reused: bool,
}

pub(super) fn announce_creating(
    ws_sender: &WsSender,
    feature_id: i64,
    worktree: WorktreeToMake<'_>,
) {
    send_envelope(
        ws_sender,
        "workflow",
        "worktree.creating",
        serde_json::json!({
            "feature_id": feature_id,
            "branch": worktree.branch,
            "path": worktree.path,
            "base": worktree.base,
            "reused": worktree.reused,
        }),
    );
}

/// Tell the client the worktree was never made, unlike a setup that failed in it.
pub(super) fn announce_create_error(ws_sender: &WsSender, feature_id: i64, error: &str) {
    send_envelope(
        ws_sender,
        "workflow",
        "worktree.setup_error",
        serde_json::json!({ "feature_id": feature_id, "stage": "create", "error": error }),
    );
}

/// Tell the client a new branch is being prepared in the project folder: it is
/// named after the prompt first, which takes the naming model a few seconds.
pub fn announce_branch_creating(ws_sender: &WsSender, feature_id: i64, base: Option<&str>) {
    send_envelope(
        ws_sender,
        "workflow",
        "branch.creating",
        serde_json::json!({ "feature_id": feature_id, "base": base }),
    );
}

/// Tell the client the project folder is now on its new `branch`.
pub fn announce_branch_created(ws_sender: &WsSender, feature_id: i64, branch: &str) {
    send_envelope(
        ws_sender,
        "workflow",
        "branch.created",
        serde_json::json!({ "feature_id": feature_id, "branch": branch }),
    );
}

/// Record the worktree and tell the client. Step, path and branch are saved
/// together or not at all: a recorded path is replayed as is on the next
/// prompt, so it must never exist without the step it starts at. A new branch
/// also records its fork point, as the compare/merge target too; a reused one
/// keeps the target resolver's existing upstream/default behavior.
pub(super) async fn persist_and_announce(
    write_pool: &SqlitePool,
    feature_id: i64,
    path_str: &str,
    branch: &str,
    target_branch: Option<&str>,
    step: InitialSetupStep,
    ws_sender: &WsSender,
) -> Result<(), String> {
    let step = match step {
        InitialSetupStep::Created => "created",
        InitialSetupStep::Ready => "ready",
    };
    let settings = [
        ("worktree_setup_step", step),
        ("worktree_path", path_str),
        ("worktree_branch", branch),
    ];
    let fork = target_branch
        .into_iter()
        .flat_map(|target| [("target_branch", target), (FORKED_FROM_SETTING, target)]);
    let mut tx = write_pool
        .begin()
        .await
        .map_err(|e| format!("DB error recording the worktree: {e}"))?;
    for (key, value) in settings.into_iter().chain(fork) {
        upsert_feature_setting(&mut *tx, feature_id, key, value)
            .await
            .map_err(|e| format!("DB error setting {key}: {e}"))?;
    }
    tx.commit()
        .await
        .map_err(|e| format!("DB error recording the worktree: {e}"))?;

    send_envelope(
        ws_sender,
        "workflow",
        "worktree.created",
        serde_json::json!({
            "feature_id": feature_id,
            "path": path_str,
            "branch": branch,
            "base": target_branch,
        }),
    );

    send_envelope(
        ws_sender,
        "feature",
        "updated",
        serde_json::json!({
            "feature_id": feature_id,
            "changed": ["settings"],
        }),
    );
    Ok(())
}
