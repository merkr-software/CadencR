import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import type { LaunchSource } from "@/lib/launch/launch-plan";
import { liveWorktreeStatus } from "@/stores/ws-launch-state";
import type { SessionEntry } from "@/stores/ws-session-types";
import { isTurnInProgress } from "@/stores/ws-turn-lifecycle";

const selectLaunchSource = (entry: SessionEntry | undefined): Partial<LaunchSource> =>
  entry
    ? {
        launchWorkspace: entry.launchWorkspace,
        worktreeStatus: liveWorktreeStatus(entry, isTurnInProgress(entry.lifecycle)),
        worktreeBranch: entry.worktreeBranch,
        worktreeBase: entry.worktreeBase,
        worktreeReused: entry.worktreeReused,
        worktreeSetupRun: entry.worktreeSetupRun,
        worktreeSetupReached: entry.worktreeSetupReached,
        worktreeError: entry.worktreeError,
        projectBranch: entry.projectBranch,
      }
    : {};

function isLaunchSource(source: Partial<LaunchSource>): source is LaunchSource {
  return source.worktreeStatus !== undefined;
}

/**
 * What a session reported of its launch, for the header and the transcript
 * alike; null without one. Not the setup's output: it changes with each line.
 */
export function useLaunchSource(sessionId: string | undefined): LaunchSource | null {
  const source = useWorkspaceSessionSelector(sessionId ?? "", selectLaunchSource);
  return isLaunchSource(source) ? source : null;
}
