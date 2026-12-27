import { useCallback, useEffect, useMemo, useState } from "react";
import { useGetFeatureSettings } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import type { WorktreeStatus } from "@/types/workflow";
import { useFeatureWorktreeInfo } from "@/hooks/useFeatureWorktreePath";
import { useLaunchSource } from "@/hooks/useLaunchSource";
import { currentWorktreeStatus, launchPlace, type LaunchPlace } from "@/lib/launch/launch-plan";
import type {
  WorktreeSetupDisplayStatus,
  WorktreeSetupHeaderProps,
} from "@/components/WorktreeSetupHeader";

export interface WorktreeSetupInput {
  featureId: number;
  projectId: number;
  /** The session whose launch events win over the saved settings, if any. */
  sessionId?: string;
  /** Retry handler invoked from the error state UI. ws-session callers always
   *  supply this; if omitted the retry button silently no-ops. */
  onRetrySetup?: () => void;
}

export interface WorktreeSetupDetailsProps {
  branch: string;
  branchExists: boolean | null;
  healthError: unknown;
  isMissing: boolean;
  place: LaunchPlace;
  featureId: number;
  sessionId?: string;
  onRetrySetup?: () => void;
}

export interface WorktreeSetupState {
  header: WorktreeSetupHeaderProps;
  details: WorktreeSetupDetailsProps;
}

/** Folded until asked for: the transcript's launch row says when a setup fails. */
function useWorktreeSetupDisclosure(featureId: number): [boolean, () => void] {
  const [isOpen, setIsOpen] = useState(false);
  useEffect((): void => setIsOpen(false), [featureId]);
  // Stable, so the memoized header (and the memo'd Git host showing it) holds.
  const toggle = useCallback(() => setIsOpen((open) => !open), []);
  return [isOpen, toggle];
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
 * A feature's worktree setup state — WS-pushed when live, persisted settings
 * otherwise — plus the details disclosure; `null` when it has no worktree.
 * Kept apart from the rendering so the feature header can put the summary in
 * its title block and the details below it.
 */
export function useWorktreeSetup(input: WorktreeSetupInput): WorktreeSetupState | null {
  const { featureId, projectId, sessionId, onRetrySetup } = input;
  const source = useLaunchSource(sessionId);
  // Always read: the recorded branch is the one a rename updates.
  const { data: settingsArray } = useGetFeatureSettings(featureId);
  const settings = useMemo(() => settingsArrayToMap(settingsArray), [settingsArray]);
  const place = useMemo(() => launchPlace(source, settings), [settings, source]);
  const status = currentWorktreeStatus(source?.worktreeStatus, settings);
  const branch = place.branch ?? "";
  const isReady = status === "ready";
  const health = useFeatureWorktreeInfo(featureId, projectId, isReady);
  const isMissing = Boolean(
    isReady && health.worktree && !health.worktree.is_main_worktree && !health.worktree.live,
  );
  const branchExists = health.worktree?.branch_exists ?? null;
  const displayStatus = displayStatusOf(status, isMissing, health.error != null, health.isLoading);
  const [isOpen, toggleOpen] = useWorktreeSetupDisclosure(featureId);

  // Memoized, so a parent re-rendering on every stream delta hands the same
  // objects down (the header's Git host is memo'd on `header`).
  const header = useMemo<WorktreeSetupHeaderProps>(
    () => ({
      branch,
      branchExists,
      status: displayStatus,
      setup: place.setup,
      createError: place.error,
      isOpen,
      onToggle: toggleOpen,
    }),
    [branch, branchExists, displayStatus, place.error, place.setup, isOpen, toggleOpen],
  );
  const details = useMemo<WorktreeSetupDetailsProps>(
    () => ({
      place,
      branch,
      branchExists,
      healthError: health.error,
      isMissing,
      featureId,
      sessionId,
      onRetrySetup,
    }),
    [branch, branchExists, featureId, health.error, isMissing, onRetrySetup, place, sessionId],
  );
  const hasWorktree = status !== "idle";
  return useMemo(() => (hasWorktree ? { header, details } : null), [details, hasWorktree, header]);
}
