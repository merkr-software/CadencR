//! A conversation's worktree from its creation to its removal: what the project
//! wants run around each step. The Git commands themselves belong to `git`.

use std::path::Path;

use tracing::debug;

use crate::domain::agents::providers::notify_worktree_created_for_all_providers;
use crate::domain::git::commands;
use crate::domain::git::feature_dir::ensure_feature_belongs_to_project;
use crate::domain::git::models::*;
use crate::domain::git::repository;
use crate::domain::git::service::{
    is_default_worktree_path, SETTING_WORKTREE_BRANCH, SETTING_WORKTREE_PATH,
};
use crate::domain::git::worktree_context::{
    build_worktree_context, resolve_source_git_root, WorktreeContext,
};
use crate::domain::projects::state::ProjectsContext;
use crate::domain::workflow::worktree::cancel_setups;
use crate::error::AppError;

use tokio_util::sync::CancellationToken;

use destroy::{run_destroy_script, run_destroy_script_in, BeforeRemoval};
pub(crate) use destroy::{RemovalConsent, DESTROY_SCRIPT_FAILED};

mod destroy;
pub mod routes;

/// `blocked_reason` of a removal that would lose uncommitted changes.
pub(crate) const DIRTY_WORKTREE: &str = "dirty_worktree";

fn dirty_worktree_response() -> SuccessResponse {
    SuccessResponse {
        success: false,
        error: Some("Worktree has uncommitted or untracked changes".into()),
        blocked_reason: Some(DIRTY_WORKTREE.into()),
    }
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

pub async fn get_worktree_info(
    state: &ProjectsContext,
    params: WorktreeInfoParams,
) -> Result<Option<WorktreeInfo>, AppError> {
    ensure_feature_belongs_to_project(&state.read_pool, params.feature_id, params.project_id)
        .await?;
    let project_path = repository::get_project_path(&state.read_pool, params.project_id).await?;
    let wt_path =
        repository::get_feature_setting(&state.read_pool, params.feature_id, SETTING_WORKTREE_PATH)
            .await?;
    let wt_path = match wt_path {
        Some(p) => p,
        None => return Ok(None),
    };
    if !crate::shared::git_context::has_git_metadata(Path::new(&project_path)).await? {
        return Ok(None);
    }
    commands::registered_worktree_for_feature_path(Path::new(&project_path), Path::new(&wt_path))
        .await
}

pub async fn create_worktree(
    state: &ProjectsContext,
    body: CreateWorktreeBody,
) -> Result<CreateWorktreeResponse, AppError> {
    ensure_feature_belongs_to_project(&state.read_pool, body.feature_id, body.project_id).await?;
    let project_path = repository::get_project_path(&state.read_pool, body.project_id).await?;
    crate::shared::git_context::require_git_metadata(Path::new(&project_path)).await?;
    let project_name = repository::get_project_name(&state.read_pool, body.project_id).await?;
    let prefix = repository::get_branch_prefix(&state.read_pool, body.project_id).await?;
    let branch_name = commands::build_branch_name(&prefix, &body.feature_title);

    let (context, branch) =
        create_and_migrate_worktree(&project_path, &project_name, &branch_name).await?;
    let session_cwd_str = context.session_cwd.to_string_lossy().to_string();

    repository::set_feature_setting(
        &state.write_pool,
        body.feature_id,
        SETTING_WORKTREE_PATH,
        &session_cwd_str,
    )
    .await?;
    repository::set_feature_setting(
        &state.write_pool,
        body.feature_id,
        SETTING_WORKTREE_BRANCH,
        &branch,
    )
    .await?;

    // TODO: Run project_settings.setup_worktree commands (e.g. `pnpm install`) after creating the worktree.
    // The legacy Electron code runs these as a separate background step via GitWorktree service.
    // This needs to be implemented here to match the legacy behavior.

    Ok(CreateWorktreeResponse {
        worktree_path: session_cwd_str,
        branch,
    })
}

/// The conversation's worktree, as `(project folder, worktree folder)`, or
/// the answer when there is none Cadencr may remove.
async fn removable_worktree(
    state: &ProjectsContext,
    project_id: i64,
    feature_id: i64,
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
    Ok(Ok((project_path, wt_path)))
}

/// Removes the worktree whatever its changes; the project's destroy commands
/// still run first, and their failure still keeps it.
pub async fn remove_worktree(
    state: &ProjectsContext,
    params: RemoveWorktreeParams,
) -> Result<SuccessResponse, AppError> {
    let (project_path, wt_path) =
        match removable_worktree(state, params.project_id, params.feature_id).await? {
            Ok(paths) => paths,
            Err(response) => return Ok(response),
        };
    cancel_setups(&state.worktree_setup_runs, &[params.feature_id]).await;
    let consent = RemovalConsent {
        force: true,
        skip_destroy_commands: false,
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
    commands::remove_worktree(Path::new(&project_path), Path::new(&wt_path), true).await?;
    repository::delete_feature_settings(
        &state.write_pool,
        params.feature_id,
        &[SETTING_WORKTREE_PATH],
    )
    .await?;
    Ok(SuccessResponse::ok())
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
    let wt_path = match removable_worktree(state, project_id, feature_id).await? {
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
    let (project_path, wt_path) =
        match removable_worktree(state, params.project_id, params.feature_id).await? {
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

pub async fn retry_worktree_setup(
    state: &ProjectsContext,
    body: RetryWorktreeBody,
) -> Result<SuccessResponse, AppError> {
    ensure_feature_belongs_to_project(&state.read_pool, body.feature_id, body.project_id).await?;
    let project_path = repository::get_project_path(&state.read_pool, body.project_id).await?;
    let project_name = repository::get_project_name(&state.read_pool, body.project_id).await?;

    // Reuse stored branch name to avoid creating duplicate worktrees
    let branch_name = match repository::get_feature_setting(
        &state.read_pool,
        body.feature_id,
        SETTING_WORKTREE_BRANCH,
    )
    .await?
    {
        Some(existing) => existing,
        None => {
            let prefix = repository::get_branch_prefix(&state.read_pool, body.project_id).await?;
            let title = repository::get_feature_title(&state.read_pool, body.feature_id)
                .await?
                .unwrap_or_else(|| "feature".to_string());
            commands::build_branch_name(&prefix, &title)
        }
    };

    let (context, branch) =
        create_and_migrate_worktree(&project_path, &project_name, &branch_name).await?;
    let session_cwd_str = context.session_cwd.to_string_lossy().to_string();

    repository::set_feature_setting(
        &state.write_pool,
        body.feature_id,
        SETTING_WORKTREE_PATH,
        &session_cwd_str,
    )
    .await?;
    repository::set_feature_setting(
        &state.write_pool,
        body.feature_id,
        SETTING_WORKTREE_BRANCH,
        &branch,
    )
    .await?;

    Ok(SuccessResponse {
        success: true,
        error: None,
        blocked_reason: None,
    })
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
    SuccessResponse {
        success: false,
        error: Some("Cannot remove the default worktree".to_string()),
        blocked_reason: Some("default_worktree".to_string()),
    }
}

async fn create_and_migrate_worktree(
    project_path: &str,
    project_name: &str,
    branch_name: &str,
) -> Result<(WorktreeContext, String), AppError> {
    let selected_project_path = Path::new(project_path);
    let source_root = resolve_source_git_root(selected_project_path)
        .await
        .map_err(|error| AppError::internal(error))?;
    let (worktree_root, branch) =
        commands::create_worktree(&source_root, branch_name, project_name).await?;
    let context = build_worktree_context(
        &source_root,
        selected_project_path,
        Path::new(&worktree_root),
    )
    .map_err(|error| AppError::internal(error))?;
    share_agent_configuration(&context.source_root, &context.worktree_root).await?;
    Ok((context, branch))
}

/// Each provider brings its own configuration into the new worktree.
async fn share_agent_configuration(
    source_root: &Path,
    worktree_root: &Path,
) -> Result<(), AppError> {
    notify_worktree_created_for_all_providers(source_root, worktree_root)
        .await
        .map_err(|error| AppError::internal(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_new_worktree_gets_the_agents_configuration_of_the_repository_root() {
        let repo = tempfile::tempdir().unwrap();
        let worktree = tempfile::tempdir().unwrap();
        let skill = ".claude/skills/root-skill/SKILL.md";
        std::fs::create_dir_all(repo.path().join(skill).parent().unwrap()).unwrap();
        std::fs::write(repo.path().join(skill), "root skill").unwrap();

        share_agent_configuration(repo.path(), worktree.path())
            .await
            .unwrap();

        assert_eq!(
            std::fs::read_to_string(worktree.path().join(skill)).unwrap(),
            "root skill"
        );
    }
}
