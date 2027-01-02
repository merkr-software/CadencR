import { useMemo } from "react";
import { useGetFeatureSettings } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import type { WorktreeStatus } from "@/types/workflow";
import { useFeatureWorktreeInfo } from "@/hooks/useFeatureWorktreePath";
import { useLaunchSource } from "@/hooks/useLaunchSource";
import { currentWorktreeStatus, launchPlace, type LaunchPlace } from "@/lib/launch/launch-plan";

export type WorktreeSetupDisplayStatus =
  | "creating"
  | "setting-up"
  | "checking"
  | "ready"
  | "removed"
  | "health-error"
  | "create-error"
  | "setup-error";

export interface WorktreeSetupInput {
  featureId: number;
  projectId: number;
  /** The session whose launch events win over the saved settings, if any. */
  sessionId?: string;
  /** Retry handler invoked from the error state UI. ws-session callers always
   *  supply this; if omitted the retry button silently no-ops. */
  onRetrySetup?: () => void;
}

/** A conversation's worktree: where it is, how far its setup is, what went wrong. */
export interface WorktreeSetupState {
  /** The branch recorded for it, "" while it is not named; the checkout may have moved since. */
  branch: string;
  branchExists: boolean | null;
  status: WorktreeSetupDisplayStatus;
  place: LaunchPlace;
  /** Its directory, once it is made. */
  path: string | null;
  healthError: unknown;
  isMissing: boolean;
  sessionId: string | undefined;
  onRetrySetup: (() => void) | undefined;
}

function displayStatusOf(
  status: WorktreeStatus,
  isMissing: boolean,
  healthFailed: boolean,
  healthLoading: boolean,
): WorktreeSetupDisplayStatus {
  if (isMissing) return "removed";
  if (healthFailed) return "health-error";
  if (status === "ready") return healthLoading ? "checking" : "ready";
  if (status === "create_error") return "create-error";
  if (status === "setup_error") return "setup-error";
  return status === "setup_running" ? "setting-up" : "creating";
}

/**
 * A feature's worktree and its setup, WS-pushed when live and persisted
 * settings otherwise; `null` when it has no worktree. One memoized object, so
 * a parent re-rendering on every stream delta hands the same one down (the
 * header's branch line and Git host are memo'd on it).
 */
export function useWorktreeSetup(input: WorktreeSetupInput): WorktreeSetupState | null {
  const { featureId, projectId, sessionId, onRetrySetup } = input;
  const source = useLaunchSource(sessionId);
  // Always read: the recorded branch is the one a rename updates.
  const { data: settingsArray } = useGetFeatureSettings(featureId);
  const settings = useMemo(() => settingsArrayToMap(settingsArray), [settingsArray]);
  const place = useMemo(() => launchPlace(source, settings), [settings, source]);
  const setupStatus = currentWorktreeStatus(source?.worktreeStatus, settings);
  const isReady = setupStatus === "ready";
  const health = useFeatureWorktreeInfo(featureId, projectId, isReady);
  const isMissing = Boolean(
    isReady && health.worktree && !health.worktree.is_main_worktree && !health.worktree.live,
  );
  const branchExists = health.worktree?.branch_exists ?? null;
  const status = displayStatusOf(setupStatus, isMissing, health.error != null, health.isLoading);
  const path = health.worktree?.worktree_path || settings.worktree_path || null;
  const hasWorktree = setupStatus !== "idle";
  return useMemo(
    () =>
      hasWorktree
        ? {
            branch: place.branch ?? "",
            branchExists,
            status,
            place,
            path,
            healthError: health.error,
            isMissing,
            sessionId,
            onRetrySetup,
          }
        : null,
    [
      branchExists,
      hasWorktree,
      health.error,
      isMissing,
      onRetrySetup,
      path,
      place,
      sessionId,
      status,
    ],
  );
}
