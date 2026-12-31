import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { useQueryClient } from "@tanstack/react-query";

import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import {
  selectGitDisplayStatus,
  selectGitStatus,
  selectGitStatusHealth,
  selectGitWorktreeError,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { getGetGitStatusQueryKey, type GitStatusSnapshot, type PrSummary } from "@/api/generated";
import { WORKTREE_UNAVAILABLE, worktreeUnavailableMessage } from "@/lib/api-errors";
import { openPullRequestExternally } from "@/lib/pr-merge";
import { useIsQueryFetching } from "@/hooks/query-activity";
import { registerGitActionHost } from "./git-action-host";
import { isActivityAction, type GitActivities } from "./gitActivity";
import {
  revalidatingGitAction,
  useGitAction,
  type GitAction,
  type GitActionState,
} from "./useGitAction";
import { useFollowedProposal } from "./useFollowedProposal";
import { useGitSubmissions } from "./useGitSubmissions";
import { useGitUpdatePending } from "./useGitUpdatePending";
import type { GitActionDialog, GitActionDialogsProps, PullRequestStep } from "./GitActionDialogs";
import type { GitStatusRetry } from "./GitActionPopoverContent";
import { useGitActionShortcuts } from "./useGitActionShortcuts";
import { useStashMutationCoordinator } from "../diff/useStashMutationCoordinator";

function useGitActionButtonState(featureId: number): {
  snapshot: GitStatusSnapshot | undefined;
  state: GitActionState;
  pr: PrSummary | undefined;
  getStashMutationBlockedReason: () => string | null;
} {
  const snapshot = useGitStatusStore(selectGitStatus(featureId));
  // A conversation shown again draws the status it showed until the new one arrives.
  const shown = useGitStatusStore(selectGitDisplayStatus(featureId));
  const statusError = useGitStatusStore((state) => state.healthByFeature[featureId]?.statusError);
  const pr = useFollowedProposal(featureId, shown);
  const updatePending = useGitUpdatePending(featureId);
  const { blockedReason: stashBlockedReason, getBlockedReason: getStashMutationBlockedReason } =
    useStashMutationCoordinator(featureId);
  const derived = useGitAction(shown, {
    updatePending,
    stashMutationBlockedReason: stashBlockedReason,
    existingPr: pr,
    statusError,
  });
  const { t } = useUiTranslation();
  // Nothing runs on a kept status: every action waits for the live one.
  const state = useMemo(
    () => (snapshot || !shown ? derived : revalidatingGitAction(derived, t)),
    [derived, shown, snapshot, t],
  );
  return useMemo(
    () => ({ snapshot, state, pr, getStashMutationBlockedReason }),
    [getStashMutationBlockedReason, pr, snapshot, state],
  );
}

function useGitStatusRetry(featureId: number): GitStatusRetry {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const health = useGitStatusStore(selectGitStatusHealth(featureId));
  const queryKey = useMemo(() => getGetGitStatusQueryKey({ feature_id: featureId }), [featureId]);
  const isConnected = useSessionStatusStore((state) => state.isConnected);
  // A live retry lasts until its subscription answers, an offline one until its request settles.
  const retryingOverHttp = useIsQueryFetching(queryKey, !isConnected);
  const subscribing = useGitStatusStore(
    (state) => state.subscriptionByFeature[featureId] === "pending",
  );
  const run = useCallback((): void => {
    const socket = useSessionStatusStore.getState();
    const git = useGitStatusStore.getState();
    if (socket.isConnected) {
      git.bumpWatcherEpoch(featureId);
    } else {
      void queryClient.refetchQueries({ queryKey, exact: true, type: "active" });
      const health = git.healthByFeature[featureId];
      if (health?.watcherError || health?.statusErrorCode === WORKTREE_UNAVAILABLE)
        socket.connect();
    }
  }, [featureId, queryClient, queryKey]);
  const pending = subscribing || retryingOverHttp;
  return useMemo(() => {
    const watch = health?.watcherError
      ? {
          label: t("workspace.git.status.liveUpdatesUnavailable", "Git live updates unavailable"),
          detail: health.watcherError,
        }
      : undefined;
    if (!health?.statusError) return { run, pending, issue: watch };
    const unavailable = health.statusErrorCode === WORKTREE_UNAVAILABLE;
    const label = unavailable
      ? t("workspace.git.status.worktreeUnavailable", "Worktree unavailable")
      : t("workspace.git.status.unavailable", "Git status unavailable");
    const statusDetail = unavailable ? worktreeUnavailableMessage(t) : health.statusError;
    const detail = watch
      ? `${statusDetail}\n${t("workspace.git.status.issueWithDetail", "{{label}}. {{detail}}", watch)}`
      : statusDetail;
    return { run, pending, issue: { label, detail } };
  }, [health, pending, run, t]);
}

export interface GitActionController {
  snapshot: GitStatusSnapshot | undefined;
  state: GitActionState;
  activities: GitActivities;
  /** Git status or live updates failed: what to say, and how to retry. */
  statusRetry: GitStatusRetry;
  /** The action picker (the desktop popover, the phone's conversation sheet). */
  pickerOpen: boolean;
  setPickerOpen: (open: boolean) => void;
  /**
   * Runs an action from the picker: closes it, then opens the action's dialog.
   * True when a dialog opened (not for a blocked action, nor an open PR), so a
   * picker knows whether focus is handed to that dialog.
   */
  runAction: (action: GitAction) => boolean;
  dialogs: GitActionDialogsProps;
}

/**
 * Which dialog is open. The pull request form sends the user to the push or
 * commit dialog and gets them back when it closes, whatever they did there.
 */
function useActiveGitDialog(): {
  activeDialog: GitActionDialog;
  setActiveDialog: (dialog: GitActionDialog) => void;
  openPullRequestStep: (step: PullRequestStep) => void;
} {
  const [activeDialog, setDialog] = useState<GitActionDialog>(null);
  const returnsToPullRequest = useRef(false);
  const setActiveDialog = useCallback((dialog: GitActionDialog): void => {
    const next = dialog === null && returnsToPullRequest.current ? "pr" : dialog;
    returnsToPullRequest.current = false;
    setDialog(next);
  }, []);
  const openPullRequestStep = useCallback((step: PullRequestStep): void => {
    returnsToPullRequest.current = true;
    setDialog(step);
  }, []);
  return useMemo(
    () => ({ activeDialog, setActiveDialog, openPullRequestStep }),
    [activeDialog, openPullRequestStep, setActiveDialog],
  );
}

/**
 * Everything a Git actions control needs, apart from its trigger: the derived
 * state, the background runs, the picker's open state, the dialogs' props and
 * the shortcuts. The dialogs must render outside the picker, so closing the
 * picker (or a dialog) backgrounds a run instead of cancelling it.
 */
export function useGitActionController(featureId: number): GitActionController {
  const { snapshot, state, pr, getStashMutationBlockedReason } = useGitActionButtonState(featureId);
  const worktreeError = useGitStatusStore(selectGitWorktreeError(featureId));
  const statusRetry = useGitStatusRetry(featureId);
  const { activeDialog, setActiveDialog, openPullRequestStep } = useActiveGitDialog();
  const handleDialogOpenChange = useCallback(
    (open: boolean) => {
      if (!open) setActiveDialog(null);
    },
    [setActiveDialog],
  );

  const submissions = useGitSubmissions(featureId, activeDialog, setActiveDialog, worktreeError);

  const [pickerOpen, setPickerOpen] = useState(false);
  const openCommit = useCallback(() => setActiveDialog("commit"), [setActiveDialog]);
  const openPush = useCallback(() => setActiveDialog("push"), [setActiveDialog]);
  const openPicker = useCallback(() => setPickerOpen(true), []);
  /** The branch's pull request, or the form that creates it. True for the form. */
  const openPullRequest = useCallback((): boolean => {
    if (!pr) setActiveDialog("pr");
    else void openPullRequestExternally(pr);
    return !pr;
  }, [pr, setActiveDialog]);

  const { activities } = submissions;
  const runAction = useCallback(
    (action: GitAction): boolean => {
      setPickerOpen(false);
      // A backgrounded run always wins: the row means "show me that run",
      // even when the snapshot would otherwise disable the action.
      if (isActivityAction(action) && activities[action]) {
        setActiveDialog(action);
        return true;
      }
      if (state.disabled[action] !== null) return false;
      if (action === "stash") {
        const blockedReason = getStashMutationBlockedReason();
        if (blockedReason) {
          toast.error(
            translateUi("workspace.git.gitActionButton.cannotStashChanges", "Cannot stash changes"),
            { description: blockedReason },
          );
          return false;
        }
      }
      if (action === "pr") return openPullRequest();
      setActiveDialog(action);
      return true;
    },
    [activities, getStashMutationBlockedReason, openPullRequest, setActiveDialog, state.disabled],
  );

  useEffect(() => registerGitActionHost(featureId, runAction), [featureId, runAction]);

  useGitActionShortcuts({
    state,
    activities,
    openCommit,
    openPush,
    openPullRequest,
    openPopover: openPicker,
  });

  const dialogs = useMemo<GitActionDialogsProps>(
    () => ({
      activeDialog: worktreeError ? null : activeDialog,
      featureId,
      snapshot,
      updateDisabledReason: state.disabled.update,
      commitSubmission: submissions.commit,
      pushSubmission: submissions.push,
      mergeSubmission: submissions.merge,
      updateSubmission: submissions.update,
      pushActivity: activities.push,
      onPullRequestStep: openPullRequestStep,
      onOpenChange: handleDialogOpenChange,
    }),
    [
      activeDialog,
      activities.push,
      featureId,
      handleDialogOpenChange,
      openPullRequestStep,
      snapshot,
      state.disabled.update,
      submissions,
      worktreeError,
    ],
  );
  return useMemo(
    () => ({
      snapshot,
      state,
      activities,
      statusRetry,
      pickerOpen,
      setPickerOpen,
      runAction,
      dialogs,
    }),
    [activities, dialogs, pickerOpen, runAction, snapshot, state, statusRetry],
  );
}
