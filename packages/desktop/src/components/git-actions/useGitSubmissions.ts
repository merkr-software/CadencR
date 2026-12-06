import { useMemo } from "react";

import type { GitActivities, GitActivity } from "./gitActivity";
import type { GitActionDialog } from "./GitActionDialogs";
import { useCommitSubmission, type CommitSubmissionController } from "./useCommitSubmission";
import type { GitOutputOutcome } from "@/stores/createGitOutputStore";
import { useMergeSubmission, type MergeSubmissionController } from "./useMergeSubmission";
import { usePushSubmission, type PushSubmissionController } from "./usePushSubmission";
import { useUpdateSubmission, type UpdateSubmissionController } from "./useUpdateSubmission";

export interface GitSubmissions {
  commit: CommitSubmissionController;
  push: PushSubmissionController;
  merge: MergeSubmissionController;
  update: UpdateSubmissionController;
  activities: GitActivities;
}

/** Submitting ⇒ running; a failed run stays discoverable until dismissed. */
function toActivity(submitting: boolean, outcome: GitOutputOutcome): GitActivity {
  if (submitting) return "running";
  return outcome === "error" ? "failed" : null;
}

/**
 * Every backgroundable run lives above the dialogs, so closing a dialog
 * backgrounds its run instead of cancelling it. A worktree that is gone
 * shows no run.
 */
export function useGitSubmissions(
  featureId: number,
  activeDialog: GitActionDialog,
  setActiveDialog: (dialog: GitActionDialog) => void,
  worktreeError: unknown,
): GitSubmissions {
  // Each run opens its own dialog: a backgrounded failure's "View output"
  // toast reopens the run it reports, not whatever was open last.
  const toggles = useMemo(() => {
    const toggle =
      (dialog: Exclude<GitActionDialog, null>) =>
      (open: boolean): void =>
        setActiveDialog(open ? dialog : null);
    return {
      commit: toggle("commit"),
      push: toggle("push"),
      merge: toggle("merge"),
      update: toggle("update"),
    };
  }, [setActiveDialog]);
  const commit = useCommitSubmission({
    featureId,
    open: activeDialog === "commit",
    onOpenChange: toggles.commit,
  });
  const push = usePushSubmission({
    featureId,
    open: activeDialog === "push",
    onOpenChange: toggles.push,
  });
  const merge = useMergeSubmission({
    featureId,
    open: activeDialog === "merge",
    onOpenChange: toggles.merge,
  });
  const update = useUpdateSubmission({
    featureId,
    open: activeDialog === "update",
    onOpenChange: toggles.update,
  });
  const hidden = Boolean(worktreeError);
  const activities: GitActivities = useMemo(
    () => ({
      commit: hidden ? null : toActivity(commit.submitting, commit.outcome),
      update: hidden ? null : toActivity(update.submitting, update.outcome),
      push: hidden ? null : toActivity(push.submitting, push.outcome),
      merge: hidden ? null : toActivity(merge.submitting, merge.outcome),
    }),
    [
      hidden,
      commit.submitting,
      commit.outcome,
      update.submitting,
      update.outcome,
      push.submitting,
      push.outcome,
      merge.submitting,
      merge.outcome,
    ],
  );
  return useMemo(
    () => ({ commit, push, merge, update, activities }),
    [activities, commit, merge, push, update],
  );
}
