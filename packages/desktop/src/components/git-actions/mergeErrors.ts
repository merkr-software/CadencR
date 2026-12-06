import { translateUi } from "@/lib/i18n/ui";
import { apiErrorMessage } from "@/lib/api-errors";

/** User-facing copy for a merge the request refused or git rejected. */
export function formatMergeError(err: unknown): string {
  return formatMergeErrorText(
    apiErrorMessage(err, translateUi("workspace.git.mergeDialog.mergeFailed", "Merge failed.")),
  );
}

// The backend returns its own structured sentences for the conflict and
// dirty-worktree cases. We only rewrite the messages that read poorly in a
// modal (the "Bad request: …" prefix) and add a generic prefix when git's
// raw error needs one. Conflict messages already start with "Merge conflict
// in …" and are passed through unchanged.
export function formatMergeErrorText(message: string | null | undefined): string {
  const cleaned = message?.replace(/^Bad request:\s*/i, "").trim();
  if (!cleaned) return translateUi("workspace.git.mergeDialog.mergeFailed", "Merge failed.");

  const normalized = cleaned.toLowerCase();
  if (normalized.includes("target branch worktree") && normalized.includes("uncommitted changes")) {
    return translateUi(
      "workspace.git.mergeDialog.cannotMergeBecauseTheTargetBranchWorktree",
      "Cannot merge because the target branch worktree has uncommitted changes. Commit, stash, or discard those changes, then try again.",
    );
  }
  if (
    normalized.includes("source feature worktree") &&
    normalized.includes("uncommitted changes")
  ) {
    return translateUi(
      "workspace.git.mergeDialog.cannotMergeBecauseTheSourceFeatureWorktree",
      "Cannot merge because the source feature worktree has uncommitted changes. Commit, stash, or discard those changes, then try again.",
    );
  }
  if (normalized.startsWith("merge conflict") || normalized.startsWith("git merge ")) {
    return cleaned;
  }

  return translateUi("workspace.git.mergeDialog.mergeFailedError", "Merge failed: {{error}}", {
    error: cleaned,
  });
}
