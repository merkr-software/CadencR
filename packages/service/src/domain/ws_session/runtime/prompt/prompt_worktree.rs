use std::time::Duration;

use crate::domain::ws_session::runtime::output::OutputTarget;
use tracing::info;

use crate::app_state::AppState;
use crate::domain::agents::adapter::RuntimeSpawnConfig;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::workflow::worktree;
use crate::domain::ws_session::auto_name::auto_name_feature;
use crate::domain::ws_session::permissions;
use crate::domain::ws_session::protocol::PromptSendPayload;

use super::super::{SessionConfig, WsSender};

/// What naming a first prompt still needs once its branch is provisioned; the
/// caller runs it with [`spawn_auto_name_if_needed`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::domain::ws_session) enum FirstPromptNaming {
    /// Provisioning named the conversation (or an existing naming run owns it).
    Done,
    /// Name the conversation in the background.
    Name,
    /// Name it in the background, then give the branch this prompt just
    /// recorded for its new worktree that name, if it is still provisional.
    NameThenRenameBranch(String),
}

/// First-prompt branch provisioning:
///
/// - `use_worktree` provisions the selected worktree at once. Naming is left to
///   the caller (after the runtime has the prompt), which then renames a
///   provisional new branch.
/// - `new_project_branch` names the feature first, then forks a branch named
///   after it in the project directory (the "From branch" flow).
///
/// Returns the naming left to do. Both paths return `Err`
/// with a user-visible message: a failed `git checkout -b` (project-branch path) or a
/// failed worktree provisioning (worktree path) must never let the agent run in
/// the project root on the project branch instead of the requested worktree.
pub(in crate::domain::ws_session) async fn prepare_branch_provisioning(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &impl OutputTarget,
    payload: &PromptSendPayload,
    feature_id: i64,
    config: &mut SessionConfig,
    options: &mut RuntimeSpawnConfig,
) -> Result<FirstPromptNaming, String> {
    // A worktree chosen on an earlier prompt whose provisioning failed is
    // provisioned now: the project root is never a substitute for it.
    let use_worktree = payload.use_worktree.unwrap_or(false)
        || worktree::provisioning_unfinished(&app_state.read_pool, feature_id)
            .await
            .map_err(|e| e.to_string())?;
    let new_project_branch = payload.new_project_branch.as_ref();
    if !use_worktree && new_project_branch.is_none() {
        return Ok(FirstPromptNaming::Name);
    }

    let progress_sender = app_state
        .ws_feature_senders
        .feature_output_sender(feature_id, sender);

    if use_worktree {
        // The worktree never waits for the naming model: a new branch starts
        // provisional and takes the conversation's name once it has one.
        // Worktree creation + setup progress must reach every device viewing
        // the feature, so create/apply against a fan-out sender rather than the
        // lone initiator socket.
        let naming = create_and_apply_worktree(
            app_state,
            write_pool,
            &progress_sender,
            feature_id,
            config,
            options,
        )
        .await?
        .map_or(
            FirstPromptNaming::Name,
            FirstPromptNaming::NameThenRenameBranch,
        );
        return Ok(naming);
    } else if let Some(branch) = new_project_branch {
        // Give the new branch a prompt-derived name when the naming slot is free.
        auto_name_first_prompt(
            app_state,
            write_pool,
            &progress_sender,
            payload,
            feature_id,
            config,
        )
        .await;
        create_project_branch_for_feature(
            app_state,
            write_pool,
            feature_id,
            branch.base.as_deref(),
        )
        .await?;
    }
    Ok(FirstPromptNaming::Done)
}

/// Record the new worktree a first prompt chose (`new_worktree`), as the
/// settings endpoint would: the base branch when one is picked (an earlier one
/// stays otherwise), then the mode. Called before anything else can fail: a
/// first prompt retried after a failure no longer carries its branch setup,
/// and only a recorded choice gets its worktree provisioned then
/// (`provisioning_unfinished`). It also replaces a mode stored when the
/// conversation was created.
pub(in crate::domain::ws_session) async fn record_new_worktree_choice(
    write_pool: &sqlx::SqlitePool,
    feature_id: i64,
    payload: &PromptSendPayload,
) -> Result<(), String> {
    let Some(choice) = &payload.new_worktree else {
        return Ok(());
    };
    let base = choice.base_branch.as_deref();
    if let Some(base) = base.filter(|base| !base.trim().is_empty()) {
        worktree::set_setting(write_pool, feature_id, "worktree_base_branch", base).await?;
    }
    worktree::set_setting(write_pool, feature_id, "worktree_mode", "new").await
}

/// "From branch" project-path flow: fork a new branch named after the
/// (now auto-named) feature in the project folder. No worktree is involved, so
/// the agent's cwd stays the project dir and nothing else changes — the git
/// status watcher picks up the moved HEAD just like any agent-driven branch
/// switch. `create_project_branch` derives the name from the feature title,
/// records it as `feature_branch`, and persists no `worktree_*` settings, so
/// the feature stays bound to its branch without being treated as having a
/// worktree.
async fn create_project_branch_for_feature(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    feature_id: i64,
    base: Option<&str>,
) -> Result<(), String> {
    let project_id = worktree::get_project_id_for_feature(&app_state.read_pool, feature_id).await?;
    let branch = worktree::create_project_branch(
        &app_state.read_pool,
        write_pool,
        feature_id,
        project_id,
        base,
    )
    .await?;
    info!(feature_id, %branch, "created project-path branch for 'from branch' prompt");
    Ok(())
}

/// How long a first prompt's naming provider waits once the agent's runtime
/// has the prompt, prewarmed or freshly spawned. A prewarmed runtime spends its
/// first ~100 ms building the model request; a naming CLI booting alongside
/// delayed that request by ~25 ms (packaged bench, replay). The header still
/// shows naming at once.
pub(in crate::domain::ws_session) const NAMING_AFTER_RUNTIME_HANDOFF: Duration =
    Duration::from_millis(250);

pub(in crate::domain::ws_session) fn spawn_auto_name_if_needed(
    naming: FirstPromptNaming,
    app_state: &AppState,
    owner: &impl OutputTarget,
    feature_id: i64,
    prompt_text: String,
    cwd: String,
    launch_after: Duration,
) {
    // The "From branch" flow already named the conversation. An agent's first
    // prompt is named here once its runtime has the prompt: a naming CLI
    // starting alongside would slow the prompt's own delivery.
    let rename = match naming {
        FirstPromptNaming::Done => return,
        FirstPromptNaming::Name => None,
        FirstPromptNaming::NameThenRenameBranch(branch) => Some(branch),
    };
    let Some(permit) = app_state.auto_name_runs.try_acquire(feature_id) else {
        return;
    };
    let write_pool = app_state.write_pool.clone();
    let feature_events = app_state.feature_events_tx.clone();
    let sender = app_state
        .ws_feature_senders
        .feature_output_sender(feature_id, owner);
    let app_state = app_state.clone();
    tokio::spawn(async move {
        if auto_name_feature(
            &write_pool,
            feature_id,
            &prompt_text,
            &cwd,
            &sender,
            launch_after,
            permit,
        )
        .await
        {
            // Refresh sidebars even on clients that aren't viewing this conversation.
            feature_events.emit(feature_id, None, FeatureEventAction::Updated);
        }
        // A new worktree's provisional branch takes the conversation's name,
        // also one the user gave before naming could.
        if let Some(branch) = rename {
            super::prompt_worktree_rename::rename_provisional_branch(
                &app_state, &sender, feature_id, &branch,
            )
            .await;
        }
    });
}

/// Give a new branch a prompt-derived title when naming can start here.
async fn auto_name_first_prompt(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &WsSender,
    payload: &PromptSendPayload,
    feature_id: i64,
    config: &SessionConfig,
) {
    // Provisioning can use the reserved branch or derive one from the current
    // title while a separate naming request finishes.
    let Some(permit) = app_state.auto_name_runs.try_acquire(feature_id) else {
        return;
    };
    if auto_name_feature(
        write_pool,
        feature_id,
        &payload.text,
        &config.cwd.to_string_lossy(),
        sender,
        Duration::ZERO,
        permit,
    )
    .await
    {
        app_state
            .feature_events_tx
            .emit(feature_id, None, FeatureEventAction::Updated);
    }
}

/// Returns the branch this prompt recorded for a new worktree, if any.
async fn create_and_apply_worktree(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &WsSender,
    feature_id: i64,
    config: &mut SessionConfig,
    options: &mut RuntimeSpawnConfig,
) -> Result<Option<String>, String> {
    let project_id = worktree::get_project_id_for_feature(&app_state.read_pool, feature_id).await?;
    apply_worktree_for_project(
        app_state, write_pool, sender, feature_id, project_id, config, options,
    )
    .await
}

async fn apply_worktree_for_project(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &WsSender,
    feature_id: i64,
    project_id: i64,
    config: &mut SessionConfig,
    options: &mut RuntimeSpawnConfig,
) -> Result<Option<String>, String> {
    // A worktree was explicitly requested. If provisioning fails, abort the
    // prompt with a surfaced error rather than silently running the agent in the
    // project root on the project branch — that degradation is the bug we're
    // fixing, and editing the project checkout unexpectedly is never safe.
    let prewarmed =
        super::prompt_pending_prewarm::take_provisional_worktree(&app_state.read_pool, feature_id)
            .await?;
    let (worktree_path, recorded_branch) = match prewarmed {
        Some(made) => {
            let branch = made.branch().to_string();
            let path = match worktree::adopt_provisional(write_pool, made, sender).await {
                Ok(path) => path,
                Err((error, made)) => {
                    super::prompt_pending_prewarm::give_back_worktree(made);
                    return Err(error);
                }
            };
            info!(feature_id, path = %path.display(), "prewarmed worktree recorded for session");
            (path, Some(branch))
        }
        None => {
            ensure_worktree_recording_branch(app_state, write_pool, sender, feature_id, project_id)
                .await?
        }
    };
    maybe_spawn_setup_commands(app_state, write_pool, sender, feature_id, &worktree_path).await?;
    super::prompt_pending_prewarm::move_into_worktree(options, &worktree_path);
    config.canonical_cwd = permissions::canonicalize_worktree(&worktree_path);
    config.cwd = worktree_path;
    Ok(recorded_branch)
}

/// [`worktree::ensure_worktree`], and the branch it recorded when no worktree
/// was recorded before (a replayed or reused one is not this prompt's).
async fn ensure_worktree_recording_branch(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &WsSender,
    feature_id: i64,
    project_id: i64,
) -> Result<(std::path::PathBuf, Option<String>), String> {
    let pool = &app_state.read_pool;
    let setting = |key| worktree::get_setting(pool, feature_id, key);
    let recorded_before = setting("worktree_path").await.map_err(|e| e.to_string())?;
    let path = worktree::ensure_worktree(
        pool,
        write_pool,
        &app_state.worktree_setup_runs,
        feature_id,
        project_id,
        sender,
    )
    .await?;
    info!(feature_id, path = %path.display(), "worktree created for session");
    let branch = match recorded_before {
        Some(_) => None,
        None => setting("worktree_branch")
            .await
            .map_err(|e| e.to_string())?,
    };
    Ok((path, branch))
}

async fn maybe_spawn_setup_commands(
    app_state: &AppState,
    write_pool: &sqlx::SqlitePool,
    sender: &WsSender,
    feature_id: i64,
    worktree_path: &std::path::Path,
) -> Result<(), String> {
    if app_state.worktree_setup_runs.is_owned(feature_id) {
        return Ok(());
    }
    let setup_step = worktree::get_setting(&app_state.read_pool, feature_id, "worktree_setup_step")
        .await
        .map_err(|e| e.to_string())?;
    if setup_step.as_deref() == Some("ready") {
        return Ok(());
    }
    let read_pool = app_state.read_pool.clone();
    let write_pool = write_pool.clone();
    let setup_runs = app_state.worktree_setup_runs.clone();
    let sender = sender.clone();
    let worktree_path = worktree_path.to_path_buf();
    tokio::spawn(async move {
        worktree::run_setup_commands(
            read_pool,
            write_pool,
            setup_runs,
            feature_id,
            worktree_path,
            sender,
        )
        .await;
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ws_session::handler::tests::support::make_active_handle;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    /// After a failed first prompt, the next one no longer carries
    /// `use_worktree`. It used to skip provisioning and run the agent in the
    /// project root; the chosen worktree is provisioned again instead, and a
    /// provisioning that fails again stops the prompt.
    #[tokio::test]
    async fn a_chosen_worktree_left_unprovisioned_is_never_replaced_by_the_project_root() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        let state = AppState::with_pool(pool.clone());
        // Not a git repository: attaching the reused branch fails.
        let project = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'QA', ?)")
            .bind(project.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Shared')")
            .execute(&pool)
            .await
            .unwrap();
        for (key, value) in [
            ("worktree_mode", "reuse"),
            ("worktree_reuse_branch", "feat/donor"),
        ] {
            worktree::set_setting(&pool, 1, key, value).await.unwrap();
        }
        let payload: PromptSendPayload =
            serde_json::from_value(serde_json::json!({"session_id": "1", "text": "pwd"})).unwrap();
        let mut config = make_active_handle(1, None).config;
        let mut options = RuntimeSpawnConfig::default();
        let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();

        let provisioned = prepare_branch_provisioning(
            &state,
            &pool,
            &sender,
            &payload,
            1,
            &mut config,
            &mut options,
        )
        .await;

        assert!(provisioned.is_err(), "{provisioned:?}");
        assert_ne!(options.cwd, project.path());
    }

    /// A conversation created with "on branch" and then sent with a new
    /// worktree picked in the composer gets that worktree: the prompt records
    /// the choice before provisioning reads it, never the stale `skip`.
    #[tokio::test]
    async fn a_new_worktree_sent_with_the_prompt_replaces_the_stored_mode() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        let state = AppState::with_pool(pool.clone());
        // Not a git repository: creating the worktree fails, the project
        // folder would have been used as is under `skip`.
        let project = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'QA', ?)")
            .bind(project.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Fresh')")
            .execute(&pool)
            .await
            .unwrap();
        worktree::set_setting(&pool, 1, "worktree_mode", "skip")
            .await
            .unwrap();
        let payload: PromptSendPayload = serde_json::from_value(serde_json::json!({
            "session_id": "1",
            "text": "pwd",
            "use_worktree": true,
            "new_worktree": { "base_branch": "develop" },
        }))
        .unwrap();
        let mut config = make_active_handle(1, None).config;
        let mut options = RuntimeSpawnConfig::default();
        let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();

        record_new_worktree_choice(&pool, 1, &payload)
            .await
            .unwrap();
        let provisioned = prepare_branch_provisioning(
            &state,
            &pool,
            &sender,
            &payload,
            1,
            &mut config,
            &mut options,
        )
        .await;

        assert!(provisioned.is_err(), "{provisioned:?}");
        assert_ne!(options.cwd, project.path());
        for (key, value) in [
            ("worktree_mode", "new"),
            ("worktree_base_branch", "develop"),
        ] {
            let stored = worktree::get_setting(&pool, 1, key).await.unwrap();
            assert_eq!(stored.as_deref(), Some(value), "{key}");
        }
    }
}
