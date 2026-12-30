//! The removal of a worktree: what the project wants run before it. The Git commands themselves belong to `git`.

use std::path::Path;

use tracing::debug;

use crate::error::AppError;
use crate::state::ProjectsContext;
use crate::workflow::worktree::cancel_setups;
use cadencr_git::commands;
use cadencr_git::feature_dir::ensure_feature_belongs_to_project;
use cadencr_git::models::*;
use cadencr_git::repository;
use cadencr_git::service::{
    is_default_worktree_path, is_external_worktree, WorktreeUsers, SETTING_WORKTREE_PATH,
};
use cadencr_git::worktree_context::{build_worktree_context, resolve_source_git_root};

use tokio_util::sync::CancellationToken;

use destroy::{run_destroy_script, run_destroy_script_in, BeforeRemoval};
pub use destroy::{RemovalConsent, DESTROY_SCRIPT_FAILED};

mod destroy;
pub mod routes;

/// `blocked_reason` of a removal that would lose uncommitted changes.
pub const DIRTY_WORKTREE: &str = "dirty_worktree";

/// `blocked_reason` of removing a worktree the user made outside Cadencr.
pub const EXTERNAL_WORKTREE: &str = "external_worktree";

/// `blocked_reason` of removing a worktree another conversation works in. No
/// consent goes past it: archiving that conversation does.
pub const SHARED_WORKTREE: &str = "shared_worktree";

fn blocked(reason: &str, error: String) -> SuccessResponse {
    SuccessResponse {
        success: false,
        error: Some(error),
        blocked_reason: Some(reason.into()),
    }
}

fn dirty_worktree_response() -> SuccessResponse {
    blocked(
        DIRTY_WORKTREE,
        "Worktree has uncommitted or untracked changes".into(),
    )
}

fn error_response(err: AppError) -> SuccessResponse {
    SuccessResponse {
        success: false,
        error: Some(err.to_string()),
        blocked_reason: None,
    }
}

fn is_dirty_worktree_remove_error(err: &AppError) -> bool {
    let message = err.to_string();
    message.contains("contains modified or untracked files")
        || message.contains("has local modifications")
        || message.contains("use --force")
}

/// Why the worktree stays when another conversation works in it.
pub async fn shared_worktree_refusal(
    state: &ProjectsContext,
    feature_id: i64,
    worktree_path: &str,
) -> Result<Option<SuccessResponse>, AppError> {
    let users = WorktreeUsers::load(&state.read_pool).await?;
    let user = users.others(feature_id, Path::new(worktree_path)).next();
    Ok(user.map(|(_, title)| {
        blocked(
            SHARED_WORKTREE,
            format!("The conversation \"{title}\" still uses this worktree"),
        )
    }))
}

/// A worktree the user made is only removed with `force`, theirs too. Its
/// changes are told of along: the same consent loses them.
async fn external_worktree_refusal(
    state: &ProjectsContext,
    feature_id: i64,
    worktree_path: &str,
) -> Result<Option<SuccessResponse>, AppError> {
    let mode =
        repository::get_feature_setting(&state.read_pool, feature_id, "worktree_mode").await?;
    let path = Path::new(worktree_path);
    if !path.is_dir() || !is_external_worktree(path, mode.as_deref()) {
        return Ok(None);
    }
    let changes = match commands::has_uncommitted_changes(path).await {
        Ok(true) => " and has uncommitted or untracked changes",
        // A probe error is left to the removal itself.
        _ => "",
    };
    Ok(Some(blocked(
        EXTERNAL_WORKTREE,
        format!("This worktree was created outside Cadencr{changes}"),
    )))
}

/// The conversation's worktree, as `(project folder, worktree folder)`, or
/// the answer when there is none Cadencr may remove, or not without `force`.
async fn removable_worktree(
    state: &ProjectsContext,
    project_id: i64,
    feature_id: i64,
    force: bool,
) -> Result<Result<(String, String), SuccessResponse>, AppError> {
    ensure_feature_belongs_to_project(&state.read_pool, feature_id, project_id).await?;
    let project_path = repository::get_project_path(&state.read_pool, project_id).await?;
    let wt_path =
        repository::get_feature_setting(&state.read_pool, feature_id, SETTING_WORKTREE_PATH)
            .await?
            .ok_or_else(|| AppError::NotFound("No worktree found for this feature".into()))?;
    if is_default_worktree_path(&project_path, &wt_path) {
        return Ok(Err(default_worktree_blocked()));
    }
    if let Some(refusal) = shared_worktree_refusal(state, feature_id, &wt_path).await? {
        return Ok(Err(refusal));
    }
    if !force {
        if let Some(refusal) = external_worktree_refusal(state, feature_id, &wt_path).await? {
            return Ok(Err(refusal));
        }
    }
    Ok(Ok((project_path, wt_path)))
}

/// The archive cleanup's destroy step: the project's destroy commands, run
/// in the conversation's worktree ahead of its removal, which then skips
/// them. A dirty worktree is refused first unless `force` (the removal's own
/// consent), so that refusal comes before any cleanup. `cancellation` (an
/// unarchive) stops them and keeps the worktree.
pub async fn run_worktree_destroy_commands(
    state: &ProjectsContext,
    project_id: i64,
    feature_id: i64,
    force: bool,
    cancellation: &CancellationToken,
) -> Result<SuccessResponse, AppError> {
    let wt_path = match removable_worktree(state, project_id, feature_id, force).await? {
        Ok((_, wt_path)) => wt_path,
        Err(response) => return Ok(response),
    };
    // A setup still running there would fight the cleanup.
    cancel_setups(&state.worktree_setup_runs, &[feature_id]).await;
    let consent = RemovalConsent {
        force,
        skip_destroy_commands: false,
    };
    match run_destroy_script(
        &state.read_pool,
        project_id,
        &wt_path,
        consent,
        cancellation,
    )
    .await
    {
        BeforeRemoval::Proceed(_) => Ok(SuccessResponse::ok()),
        BeforeRemoval::Stop(response) => Ok(response),
    }
}

pub async fn delete_worktree(
    state: &ProjectsContext,
    params: DeleteWorktreeParams,
) -> Result<SuccessResponse, AppError> {
    let (project_path, wt_path) = match removable_worktree(
        state,
        params.project_id,
        params.feature_id,
        params.force,
    )
    .await?
    {
        Ok(paths) => paths,
        Err(response) => return Ok(response),
    };

    // A live Neovim has this worktree as its cwd (and may hold swap files in
    // it), so `git worktree remove` would fail or leave residue. `/api/terminal/
    // kill` deliberately spares the editor PTY, which makes this the last point
    // where it can still be torn down. Errors are ignored: not running is the
    // common case, and a stubborn process should not block the removal.
    if let Err(error) = state.host.stop_editor(params.feature_id).await {
        debug!(%error, feature_id = params.feature_id, "no neovim to stop before worktree removal");
    }
    // Same for a setup script still running in it.
    cancel_setups(&state.worktree_setup_runs, &[params.feature_id]).await;
    // Then the user's own cleanup, while the worktree still exists.
    let consent = RemovalConsent {
        force: params.force,
        skip_destroy_commands: params.skip_destroy_commands,
    };
    let cancellation = CancellationToken::new();
    let _slot = match run_destroy_script(
        &state.read_pool,
        params.project_id,
        &wt_path,
        consent,
        &cancellation,
    )
    .await
    {
        BeforeRemoval::Proceed(slot) => slot,
        BeforeRemoval::Stop(response) => return Ok(response),
    };

    match commands::remove_worktree(Path::new(&project_path), Path::new(&wt_path), params.force)
        .await
    {
        Ok(_) => {
            repository::delete_feature_settings(
                &state.write_pool,
                params.feature_id,
                &[SETTING_WORKTREE_PATH],
            )
            .await?;
            Ok(SuccessResponse::ok())
        }
        Err(e) if !params.force && is_dirty_worktree_remove_error(&e) => {
            Ok(dirty_worktree_response())
        }
        Err(e) => Ok(error_response(e)),
    }
}

pub async fn remove_orphan_worktree(
    state: &ProjectsContext,
    body: RemoveOrphanWorktreeBody,
) -> Result<SuccessResponse, AppError> {
    let project_path = repository::get_project_path(&state.read_pool, body.project_id).await?;
    if is_default_worktree_path(&project_path, &body.worktree_path) {
        return Ok(default_worktree_blocked());
    }
    if let Err(error) = commands::require_registered_worktree(
        Path::new(&project_path),
        Path::new(&body.worktree_path),
    )
    .await
    {
        return Ok(error_response(error));
    }
    // Like a feature's, the commands run in the project's folder within the
    // worktree (a monorepo sub-project), not at the worktree's root.
    let script_cwd = orphan_session_cwd(&project_path, &body.worktree_path);
    let consent = RemovalConsent {
        force: body.force,
        skip_destroy_commands: body.skip_destroy_commands,
    };
    let _slot = match run_destroy_script_in(
        &state.read_pool,
        body.project_id,
        &body.worktree_path,
        script_cwd,
        consent,
        &CancellationToken::new(),
    )
    .await
    {
        BeforeRemoval::Proceed(slot) => slot,
        BeforeRemoval::Stop(response) => return Ok(response),
    };
    match commands::remove_worktree(
        Path::new(&project_path),
        Path::new(&body.worktree_path),
        body.force,
    )
    .await
    {
        Ok(_) => Ok(SuccessResponse::ok()),
        Err(e) if !body.force && is_dirty_worktree_remove_error(&e) => {
            Ok(dirty_worktree_response())
        }
        Err(e) => Ok(error_response(e)),
    }
}

async fn orphan_session_cwd(project_path: &str, worktree_path: &str) -> Result<String, String> {
    let selected = Path::new(project_path);
    let source_root = resolve_source_git_root(selected).await?;
    let context = build_worktree_context(&source_root, selected, Path::new(worktree_path))?;
    Ok(context.session_cwd.to_string_lossy().into_owned())
}

fn default_worktree_blocked() -> SuccessResponse {
    blocked(
        "default_worktree",
        "Cannot remove the default worktree".into(),
    )
}
