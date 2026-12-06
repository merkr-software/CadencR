/**
 * Background state of the Git actions a user can send to the background:
 * closing their dialog leaves the run going, and the header's button and
 * picker row turn into the way back into its output.
 */
import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import type { GitAction } from "./useGitAction";

/**
 * Background state of a long-running Git action. `null` means nothing is
 * in flight, so the action behaves normally; otherwise the button and the
 * picker turn into a way back into the still-live output.
 */
export type GitActivity = "running" | "failed" | null;

/** Actions that can be busy in the background, in primary-button priority order. */
export const ACTIVITY_ACTIONS = ["commit", "update", "push", "merge"] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/** Per-action background state. */
export type GitActivities = Record<ActivityAction, GitActivity>;

export const NO_GIT_ACTIVITIES: GitActivities = {
  commit: null,
  update: null,
  push: null,
  merge: null,
};

export function isActivityAction(action: GitAction): action is ActivityAction {
  return (ACTIVITY_ACTIONS as readonly GitAction[]).includes(action);
}

/** Button copy while a run is in flight or has failed. */
export function gitActivityLabel(
  action: ActivityAction,
  activity: Exclude<GitActivity, null>,
  t: UiTranslator = translateUi,
): string {
  const running = activity === "running";
  switch (action) {
    case "commit":
      return running
        ? t("workspace.git.useGitAction.committing", "Committing")
        : t("workspace.git.useGitAction.commitFailed", "Commit failed");
    case "push":
      return running
        ? t("workspace.git.useGitAction.pushing", "Pushing")
        : t("workspace.git.useGitAction.pushFailed", "Push failed");
    case "merge":
      return running
        ? t("workspace.git.gitActivity.merging", "Merging")
        : t("workspace.git.gitActivity.mergeFailed", "Merge failed");
    case "update":
      return running
        ? t("workspace.git.gitActivity.updating", "Updating")
        : t("workspace.git.gitActivity.updateFailed", "Update failed");
  }
}

/**
 * Tooltip and picker-row copy: a backgrounded run turns its row into "show
 * me that output", which is the only way back into it.
 */
export function gitActivityHint(
  action: ActivityAction,
  activity: Exclude<GitActivity, null>,
  t: UiTranslator = translateUi,
): string {
  const running = activity === "running";
  switch (action) {
    case "commit":
      return running
        ? t("workspace.git.useGitAction.commitProgress", "View commit progress")
        : t("workspace.git.useGitAction.commitError", "View commit error");
    case "push":
      return running
        ? t("workspace.git.useGitAction.pushProgress", "View push progress")
        : t("workspace.git.useGitAction.pushError", "View push error");
    case "merge":
      return running
        ? t("workspace.git.gitActivity.mergeProgress", "View merge progress")
        : t("workspace.git.gitActivity.mergeError", "View merge error");
    case "update":
      return running
        ? t("workspace.git.gitActivity.updateProgress", "View update progress")
        : t("workspace.git.gitActivity.updateError", "View update error");
  }
}

/** The busiest action to surface on the primary button, if any. */
export function activeGitActivity(
  activities: GitActivities,
): { action: ActivityAction; activity: Exclude<GitActivity, null> } | null {
  for (const action of ACTIVITY_ACTIONS) {
    const activity = activities[action];
    if (activity) return { action, activity };
  }
  return null;
}
