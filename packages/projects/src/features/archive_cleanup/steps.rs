//! What each cleanup step does, once. Every step is idempotent: run again
//! after it already happened, it finds nothing to do (no live shell, no tab,
//! no worktree, a branch already gone) and reports done or skipped.

use tokio_util::sync::CancellationToken;

use super::{StepName, StepOutcome};
use crate::error::AppError;
use crate::host::ProjectsHost;
use crate::state::ProjectsContext;
use crate::workflow::worktree_lifecycle;
use cadencr_git::models::{DeleteFeatureBranchParams, DeleteWorktreeParams, SuccessResponse};
use cadencr_git::repository::{get_feature_setting, SETTING_WORKTREE_PATH};
use cadencr_git::service as git_service;

/// Git refusals that mean the option doesn't apply to this conversation (the
/// dialog doesn't offer it), rather than a cleanup that went wrong.
const UNAVAILABLE_BLOCKS: [&str; 4] = [
    "default_worktree",
    "default_branch",
    "target_branch",
    worktree_lifecycle::SHARED_WORKTREE,
];

/// Why a browser step waits: it runs when the desktop app registers its bridge.
pub(super) const WAITING_FOR_DESKTOP: &str = "waiting for the desktop app";

/// `force` is what the user confirmed losing (for the destroy commands, the
/// worktree removal's); `cancellation` (an unarchive) stops destroy commands
/// still running.
pub(super) async fn run(
    state: &ProjectsContext,
    project_id: i64,
    feature_id: i64,
    step: StepName,
    consent: worktree_lifecycle::RemovalConsent,
    cancellation: &CancellationToken,
) -> StepOutcome {
    match step {
        StepName::Terminals => {
            let killed = state.host.close_terminals(feature_id);
            StepOutcome::done(Some(format!("killed {killed} shell(s)")))
        }
        StepName::BrowserTabs => close_browser_tabs(&*state.host, feature_id).await,
        StepName::DestroyCommands => git_outcome(
            worktree_lifecycle::run_worktree_destroy_commands(
                state,
                project_id,
                feature_id,
                consent.force,
                cancellation,
            )
            .await,
        ),
        StepName::Worktree => {
            let params = DeleteWorktreeParams {
                project_id,
                feature_id,
                force: consent.force,
                // Ran in their own step, when the plan has one.
                skip_destroy_commands: consent.skip_destroy_commands,
            };
            // Also cancels a setup still running in the worktree.
            git_outcome(worktree_lifecycle::delete_worktree(state, params).await)
        }
        StepName::Branch => {
            // Keyed on the recorded branch, not the worktree: a retry comes
            // after an earlier run removed the worktree.
            if let Some(outcome) = branch_in_use(state, feature_id).await {
                return outcome;
            }
            let params = DeleteFeatureBranchParams {
                project_id,
                feature_id,
                force: consent.force,
            };
            git_outcome(git_service::delete_feature_branch(&state.git, params).await)
        }
    }
}

/// The branch of a worktree kept for another conversation stays checked out
/// there: Git would refuse to delete it.
async fn branch_in_use(state: &ProjectsContext, feature_id: i64) -> Option<StepOutcome> {
    let refusal = async {
        let path = get_feature_setting(&state.read_pool, feature_id, SETTING_WORKTREE_PATH).await?;
        let Some(path) = path else { return Ok(None) };
        worktree_lifecycle::shared_worktree_refusal(state, feature_id, &path).await
    };
    match refusal.await {
        Ok(None) => None,
        Ok(Some(refusal)) => Some(git_outcome(Ok(refusal))),
        Err(error) => Some(git_outcome(Err(error))),
    }
}

/// Without a desktop the step stays pending until one registers.
async fn close_browser_tabs(host: &dyn ProjectsHost, feature_id: i64) -> StepOutcome {
    match host.close_browser_tabs(feature_id).await {
        Ok(Some(closed)) => StepOutcome::done(Some(format!("closed {closed} tab(s)"))),
        Ok(None) => StepOutcome::pending(Some(WAITING_FOR_DESKTOP.into())),
        Err(message) => StepOutcome::failed(message),
    }
}

fn git_outcome(result: Result<SuccessResponse, AppError>) -> StepOutcome {
    match result {
        Ok(response) if response.success => StepOutcome::done(None),
        Ok(SuccessResponse {
            blocked_reason: Some(reason),
            error,
            ..
        }) => {
            let message = error.unwrap_or_else(|| reason.clone());
            if UNAVAILABLE_BLOCKS.contains(&reason.as_str()) {
                return StepOutcome::skipped(message);
            }
            StepOutcome::blocked(reason, message)
        }
        Ok(response) => StepOutcome::failed(
            response
                .error
                .unwrap_or_else(|| "The git operation failed".into()),
        ),
        // No worktree, or no recorded branch: nothing to remove.
        Err(AppError::NotFound(reason)) => StepOutcome::skipped(reason),
        Err(error) => StepOutcome::failed(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::archive_cleanup::StepStatus;

    fn blocked(reason: &str, error: &str) -> StepOutcome {
        git_outcome(Ok(SuccessResponse {
            success: false,
            error: Some(error.into()),
            blocked_reason: Some(reason.into()),
        }))
    }

    #[test]
    fn a_refusal_the_user_can_force_is_blocked_with_its_code() {
        let outcome = blocked(
            "dirty_worktree",
            "Worktree has uncommitted or untracked changes",
        );
        assert_eq!(outcome.status, StepStatus::Blocked);
        assert_eq!(outcome.reason.as_deref(), Some("dirty_worktree"));
        let failed = git_outcome(Err(AppError::internal("x")));
        assert_eq!(failed.status, StepStatus::Failed);
    }

    #[test]
    fn an_option_the_dialog_would_not_offer_is_skipped() {
        let outcome = blocked("default_branch", "Cannot remove the default branch");
        assert_eq!(outcome.status, StepStatus::Skipped);
        assert_eq!(
            outcome.reason.as_deref(),
            Some("Cannot remove the default branch")
        );
        let missing = git_outcome(Err(AppError::NotFound(
            "No worktree found for this feature".into(),
        )));
        assert_eq!(missing.status, StepStatus::Skipped);
    }

    #[tokio::test]
    async fn without_a_desktop_the_browser_step_waits_for_one() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = ProjectsContext::quiet(pool);
        let cancellation = CancellationToken::new();
        let consent = worktree_lifecycle::RemovalConsent::default();
        let outcome = run(&state, 1, 1, StepName::BrowserTabs, consent, &cancellation).await;
        assert_eq!(outcome.status, StepStatus::Pending);
        assert_eq!(outcome.reason.as_deref(), Some(WAITING_FOR_DESKTOP));
    }
}
