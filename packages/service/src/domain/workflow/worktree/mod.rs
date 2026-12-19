//! Worktree provisioning entry points.
//!
//! `ensure_worktree` is the single dispatch entry the WS handlers call.
//! It picks one of three modes (`Skip` / `Reuse` / `New`) based on
//! `feature_settings`, then delegates to the matching helper. Each mode
//! is a tiny submodule:
//!
//! - [`branch`] — branch-name construction.
//! - [`db`] — `feature_settings` + project lookups shared across modes.
//! - [`new_branch`] — `WorktreeMode::New` helpers (`ensure_new_branch_name`,
//!   `add_new_worktree`). Also hosts the worktree-free `create_branch_in_project`
//!   used by [`create_project_branch`] (the "From branch" project-path flow).
//! - [`reuse`] — `WorktreeMode::Reuse` (`attach_to_existing_branch`,
//!   `WorktreeAttached`).
//! - [`setup`] — `run_setup_commands`: streams the project's setup script
//!   into the freshly-created worktree.
//! - [`destroy`] — `run_destroy_commands`: runs the project's destroy script
//!   inside a worktree just before it is removed.
//! - [`envelope`] — tiny `WsEnvelope` send helper.

mod branch;
mod db;
mod destroy;
mod envelope;
pub(crate) mod launch_preflight;
mod new_branch;
mod provisional;
mod replay;
mod reuse;
mod setup;
mod setup_events;
mod setup_finish;
mod setup_output;
mod setup_state;
mod unfinished;

pub use crate::domain::features::run_registry::FeatureRunRegistry as WorktreeSetupRegistry;
pub use branch::named_from_provisional;
pub use db::{
    get_project_directory, get_project_id_for_feature, get_setting, read_worktree_mode,
    resolve_feature_cwd, resolve_live_worktree, set_setting,
};
pub use destroy::{resolve_destroy_commands, run_destroy_commands, DestroyError};
pub use new_branch::branch_prefix;
pub(crate) use new_branch::only_remote_branch;
pub use provisional::{
    adopt_provisional, create_provisional, discard_provisional, head_state, head_state_is,
    provisional_markers_dir, sweep_provisional_markers, ProvisionalWorktree,
};
pub use replay::replay_persisted_state;
pub use reuse::attach_to_existing_branch;
pub use setup::{cancel_setups, run_setup_commands};
pub use unfinished::{finish_provisioning, provisioning_unfinished};

use std::path::PathBuf;

use sqlx::SqlitePool;

use crate::domain::features::repository::upsert_feature_setting;
use crate::domain::git::worktree_context::{
    build_worktree_context, resolve_source_git_root, WorktreeContext,
};
use crate::domain::workflow::ws_sender::WsSender;
use crate::shared::worktree_paths::compute_worktree_path;

use db::{lookup_project, read_base_branch};
use envelope::send_envelope;

/// User-selected worktree provisioning mode for a feature. Read from
/// `feature_settings` (legacy `skip_worktree=true` is mapped to `Skip`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeMode {
    New,
    Reuse(String),
    Skip,
}

/// Idempotent worktree creation orchestrator. Reads `worktree_mode` from
/// feature settings and dispatches to the matching helper. Legacy
/// `skip_worktree=true` is mapped to `WorktreeMode::Skip`.
pub async fn ensure_worktree(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    setup_runs: &WorktreeSetupRegistry,
    feature_id: i64,
    project_id: i64,
    ws_sender: &WsSender,
) -> Result<PathBuf, String> {
    let mode = read_worktree_mode(read_pool, feature_id)
        .await
        .map_err(|e| e.to_string())?;

    if matches!(mode, WorktreeMode::Skip) {
        return ensure_skip(read_pool, feature_id, project_id, ws_sender).await;
    }

    if let Some(existing) =
        replay_persisted_state(read_pool, write_pool, setup_runs, feature_id, ws_sender).await?
    {
        return Ok(existing);
    }

    let result = match mode {
        WorktreeMode::Skip => unreachable!("handled above"),
        WorktreeMode::Reuse(branch) => {
            ensure_reuse(
                read_pool, write_pool, feature_id, project_id, &branch, ws_sender,
            )
            .await
        }
        WorktreeMode::New => {
            ensure_new(read_pool, write_pool, feature_id, project_id, ws_sender).await
        }
    };

    // Surface a provisioning failure on the worktree chip (which may already be
    // showing "creating") before the error propagates up to pause the prompt —
    // the caller must never fall back to running the agent in the project root.
    if let Err(ref error) = result {
        send_envelope(
            ws_sender,
            "workflow",
            "worktree.setup_error",
            serde_json::json!({ "feature_id": feature_id, "error": error }),
        );
    }
    result
}

/// Create a new branch forked from `base` (or the project's current HEAD),
/// checked out in the **project path itself** — no worktree and no setup
/// script. This backs the "From branch" UX, which is deliberately
/// worktree-free: the agent runs in the project folder exactly like
/// "On branch", just on a freshly forked branch. Called from the prompt send
/// flow *after* auto-naming (see `prepare_branch_provisioning`) so the branch
/// name reflects the prompt-derived feature title, matching how the worktree
/// path names its branch. Returns the new branch name. A conversation another
/// machine started never overwrites an ignored file here to switch.
///
/// The name is recorded under `feature_branch` — never `worktree_branch`,
/// which the UI reads as "this feature has a worktree". Without that record
/// nothing remembers which branch the conversation is bound to, and every git
/// surface falls back to whatever the shared project checkout has at HEAD
/// (see `git::service::feature_branch`).
pub async fn create_project_branch(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
    base: Option<&str>,
) -> Result<String, String> {
    let project_dir = get_project_directory(read_pool, project_id).await?;
    let branch = new_branch::derive_branch_name(read_pool, feature_id, project_id).await?;
    let keep_ignored =
        crate::domain::features::launch_key::started_elsewhere(read_pool, feature_id)
            .await
            .map_err(|e| e.to_string())?;
    new_branch::create_branch_in_project(&project_dir, &branch, base, keep_ignored).await?;
    set_setting(
        write_pool,
        feature_id,
        crate::domain::git::service::SETTING_FEATURE_BRANCH,
        &branch,
    )
    .await?;
    Ok(branch)
}

/// The branch and worktree path a `New` worktree will be provisioned with,
/// chosen now: the branch name is persisted exactly as provisioning would
/// persist it, so the first prompt creates this worktree on this branch.
pub async fn reserve_new_worktree(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
) -> Result<(String, String), String> {
    let (_, project_name) = lookup_project(read_pool, project_id).await?;
    let branch =
        new_branch::ensure_new_branch_name(read_pool, write_pool, feature_id, project_id).await?;
    let path = compute_worktree_path(&project_name, &branch).await?;
    Ok((branch, path))
}

/// `worktree_mode == "skip"` path: return the project dir as the worktree.
async fn ensure_skip(
    read_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
    ws_sender: &WsSender,
) -> Result<PathBuf, String> {
    let project_dir = get_project_directory(read_pool, project_id).await?;
    send_envelope(
        ws_sender,
        "workflow",
        "worktree.ready",
        serde_json::json!({ "feature_id": feature_id }),
    );
    Ok(PathBuf::from(project_dir))
}

/// `worktree_mode == "new"` path: build a fresh worktree on a brand-new
/// branch derived from the feature title. When `worktree_base_branch` is set,
/// the new branch forks from that ref; otherwise it forks from the project's
/// current HEAD (today's behavior).
async fn ensure_new(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
    ws_sender: &WsSender,
) -> Result<PathBuf, String> {
    let (project_dir, project_name) = lookup_project(read_pool, project_id).await?;
    let branch =
        new_branch::ensure_new_branch_name(read_pool, write_pool, feature_id, project_id).await?;
    let path_str = compute_worktree_path(&project_name, &branch).await?;
    let base_branch = read_base_branch(read_pool, feature_id)
        .await
        .map_err(|e| e.to_string())?;

    send_envelope(
        ws_sender,
        "workflow",
        "worktree.creating",
        serde_json::json!({
            "feature_id": feature_id,
            "branch": branch,
            "path": path_str,
        }),
    );

    let (context, target_branch) =
        new_branch::create_branch_worktree(&project_dir, &branch, path_str, base_branch.as_deref())
            .await?;
    let session_cwd_str = context.session_cwd.to_string_lossy().to_string();
    persist_and_announce(
        write_pool,
        feature_id,
        &session_cwd_str,
        &branch,
        target_branch.as_deref(),
        InitialSetupStep::Created,
        ws_sender,
    )
    .await?;
    Ok(context.session_cwd)
}

/// `worktree_mode == "reuse"` path: attach to `branch`, sharing an existing
/// worktree if one is already checked out, otherwise creating a fresh
/// worktree on the same branch.
async fn ensure_reuse(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
    branch: &str,
    ws_sender: &WsSender,
) -> Result<PathBuf, String> {
    let (project_dir, project_name) = lookup_project(read_pool, project_id).await?;
    // Mirror the `New` envelope sequence so the frontend's worktree state
    // machine has a consistent shape regardless of mode.
    send_envelope(
        ws_sender,
        "workflow",
        "worktree.creating",
        serde_json::json!({
            "feature_id": feature_id,
            "branch": branch,
            "path": serde_json::Value::Null,
        }),
    );

    let source_root = resolve_source_git_root(std::path::Path::new(&project_dir)).await?;
    let attached = attach_to_existing_branch(branch, &source_root, &project_name).await?;
    let context = build_worktree_context(
        &source_root,
        std::path::Path::new(&project_dir),
        std::path::Path::new(&attached.worktree_path),
    )?;
    let session_cwd_str = context.session_cwd.to_string_lossy().to_string();

    // Shared worktree: the donor feature already ran its setup commands, so
    // this one starts ready. Recorded with the path, never after it: a path
    // saved without `ready` would rerun setup in the donor's worktree.
    let step = if attached.was_already_attached {
        InitialSetupStep::Ready
    } else {
        InitialSetupStep::Created
    };
    persist_and_announce(
        write_pool,
        feature_id,
        &session_cwd_str,
        &attached.branch,
        None,
        step,
        ws_sender,
    )
    .await?;

    if attached.was_already_attached {
        send_envelope(
            ws_sender,
            "workflow",
            "worktree.ready",
            serde_json::json!({ "feature_id": feature_id }),
        );
    } else {
        notify_provider_worktree_created(&context).await?;
    }
    // Else: the ws-session prompt path spawns `run_setup_commands` exactly as
    // it does for the `New` path.

    Ok(context.session_cwd)
}

async fn notify_provider_worktree_created(context: &WorktreeContext) -> Result<(), String> {
    crate::domain::agents::providers::notify_worktree_created_for_all_providers(
        &context.source_root,
        &context.worktree_root,
    )
    .await
    .map_err(|e| e.to_string())
}

/// Persist worktree path + branch to `feature_settings` and emit
/// `worktree.created` + `feature.updated` envelopes. New branches also record
/// their fork point as the compare/merge target; reused branches preserve the
/// target resolver's existing upstream/default behavior.
/// The setup step a newly recorded worktree starts at.
#[derive(Clone, Copy)]
enum InitialSetupStep {
    /// Its own worktree: the setup commands run next.
    Created,
    /// A worktree shared with the feature that set it up.
    Ready,
}

/// Record the worktree and tell the client. Step, path and branch are saved
/// together or not at all: a recorded path is replayed as is on the next
/// prompt, so it must never exist without the step it starts at.
async fn persist_and_announce(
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
    let target = target_branch.map(|target| ("target_branch", target));
    let mut tx = write_pool
        .begin()
        .await
        .map_err(|e| format!("DB error recording the worktree: {e}"))?;
    for (key, value) in settings.into_iter().chain(target) {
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

#[cfg(test)]
mod tests {
    use super::*;

    async fn make_pool() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect(":memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, \
             PRIMARY KEY (feature_id, key))",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    /// The path used to be saved before the step: with the `ready` write of a
    /// shared worktree refused, the next prompt replayed the path and reran
    /// setup in the donor feature's worktree. Now nothing is recorded.
    #[tokio::test]
    async fn a_worktree_path_is_never_saved_without_its_setup_step() {
        let pool = make_pool().await;
        sqlx::query(
            "CREATE TRIGGER refuse_step BEFORE INSERT ON feature_settings \
             WHEN NEW.key = 'worktree_setup_step' \
             BEGIN SELECT RAISE(FAIL, 'refused'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();

        let saved = persist_and_announce(
            &pool,
            1,
            "/worktrees/shared",
            "feat/a",
            None,
            InitialSetupStep::Ready,
            &sender,
        )
        .await;

        assert!(saved.is_err());
        assert_eq!(get_setting(&pool, 1, "worktree_path").await.unwrap(), None);
    }

    /// "From branch" in a folder where `secret.env` is ignored, from a base
    /// that tracks it: another machine's conversation keeps the file and is
    /// refused, a local one keeps Git's behavior.
    #[tokio::test]
    async fn a_conversation_from_another_machine_never_overwrites_an_ignored_file() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        crate::shared::git_cli::run_git(&["init", "-q", "-b", "main"], repo)
            .await
            .unwrap();
        crate::domain::git::workflow_service::ignored_file_tracked_by(repo).await;
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', ?)")
            .bind(repo.to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO features (id, project_id, title, status) VALUES
               (1, 1, 'Local', 'active'), (2, 1, 'Remote', 'active');
             INSERT INTO feature_launch_keys (launch_key, feature_id)
               VALUES ('6f1c1e9a-1d2b-4c3d-8e4f-5a6b7c8d9e0f', 2);",
        )
        .execute(&pool)
        .await
        .unwrap();

        let refused = create_project_branch(&pool, &pool, 2, 1, Some("tracked")).await;
        assert!(
            refused
                .as_ref()
                .is_err_and(|e| e.contains("would be overwritten")),
            "{refused:?}"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("secret.env")).unwrap(),
            "mine\n"
        );

        create_project_branch(&pool, &pool, 1, 1, Some("tracked"))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("secret.env")).unwrap(),
            "theirs\n"
        );
    }

    #[tokio::test]
    async fn read_worktree_mode_defaults_to_new() {
        let pool = make_pool().await;
        assert_eq!(
            read_worktree_mode(&pool, 1).await.unwrap(),
            WorktreeMode::New
        );
    }

    #[tokio::test]
    async fn read_worktree_mode_legacy_skip_true_maps_to_skip() {
        let pool = make_pool().await;
        set_setting(&pool, 1, "skip_worktree", "true")
            .await
            .unwrap();
        assert_eq!(
            read_worktree_mode(&pool, 1).await.unwrap(),
            WorktreeMode::Skip
        );
    }

    #[tokio::test]
    async fn read_worktree_mode_explicit_skip_value() {
        let pool = make_pool().await;
        set_setting(&pool, 1, "worktree_mode", "skip")
            .await
            .unwrap();
        assert_eq!(
            read_worktree_mode(&pool, 1).await.unwrap(),
            WorktreeMode::Skip
        );
    }

    #[tokio::test]
    async fn read_worktree_mode_reuse_requires_branch_else_falls_back() {
        let pool = make_pool().await;
        set_setting(&pool, 1, "worktree_mode", "reuse")
            .await
            .unwrap();
        // No reuse_branch → falls back to New (defense in depth).
        assert_eq!(
            read_worktree_mode(&pool, 1).await.unwrap(),
            WorktreeMode::New
        );

        set_setting(&pool, 1, "worktree_reuse_branch", "feat/x")
            .await
            .unwrap();
        assert_eq!(
            read_worktree_mode(&pool, 1).await.unwrap(),
            WorktreeMode::Reuse("feat/x".into())
        );
    }

    /// An unreadable mode used to read as unset, i.e. `New`: a feature that
    /// chose to skip the worktree would have had one provisioned.
    #[tokio::test]
    async fn read_worktree_mode_fails_when_settings_are_unreadable() {
        let pool = make_pool().await;
        sqlx::query("DROP TABLE feature_settings")
            .execute(&pool)
            .await
            .unwrap();
        assert!(read_worktree_mode(&pool, 1).await.is_err());
    }
}
