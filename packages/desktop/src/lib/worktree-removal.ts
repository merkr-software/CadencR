/**
 * The service's `blocked_reason` when the project's destroy commands failed
 * and the worktree was kept. Removing it anyway takes the user's explicit
 * consent (`skip_destroy_commands`), apart from the consent to lose changes.
 */
export const DESTROY_SCRIPT_FAILED = "destroy_script_failed";

/** The service's `blocked_reason` for a worktree with uncommitted or
 * untracked changes: removing it anyway takes the consent to lose them. */
export const DIRTY_WORKTREE = "dirty_worktree";
