/**
 * What a session's launch reported: where its first turn runs (a worktree, a
 * new branch in the project folder) and how far the setup commands are. Set by
 * the `workflow` events (`ws-worktree-handler`).
 */
import type { WorktreeSetupRun } from "@/lib/launch/setup-run";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";
import type { WorktreeStatus } from "@/types/workflow";

/** Where the first prompt asked to run. */
export type LaunchWorkspace = "worktree" | "project_branch" | "project";

/** The branch the project folder moves to, named after the prompt first. */
export interface ProjectBranchLaunch {
  created: boolean;
  /** The branch it forks from; null for the one the folder is on. */
  base: string | null;
  name: string | null;
}

export interface SessionLaunchState {
  /**
   * What this device asked for with the first prompt, known before the backend
   * reports anything. Null where another device or an agent sent it.
   */
  launchWorkspace: LaunchWorkspace | null;
  worktreeStatus: WorktreeStatus;
  worktreePath: string | null;
  worktreeBranch: string | null;
  /** The branch a new worktree was forked from. */
  worktreeBase: string | null;
  /** The worktree attaches to a branch that already existed. */
  worktreeReused: boolean;
  worktreeSetupRun: WorktreeSetupRun | null;
  /** Index of the setup command under way; -1 before the first one starts. */
  worktreeSetupReached: number;
  worktreeSetupOutput: string[];
  worktreeError: string | null;
  projectBranch: ProjectBranchLaunch | null;
}

export function createSessionLaunchState(): SessionLaunchState {
  return {
    launchWorkspace: null,
    worktreeStatus: "idle",
    worktreePath: null,
    worktreeBranch: null,
    worktreeBase: null,
    worktreeReused: false,
    worktreeSetupRun: null,
    worktreeSetupReached: -1,
    worktreeSetupOutput: [],
    worktreeError: null,
    projectBranch: null,
  };
}

/**
 * The worktree's status: `creating` as soon as the prompt asking for one is
 * sent, since the backend may report nothing before it is made.
 */
export function liveWorktreeStatus(
  { launchWorkspace, worktreeStatus }: SessionLaunchState,
  turnInProgress: boolean,
): WorktreeStatus {
  const awaited = turnInProgress && worktreeStatus === "idle" && launchWorkspace === "worktree";
  return awaited ? "creating" : worktreeStatus;
}

/** Where a first prompt sent with `options` runs. */
export function launchWorkspaceOf({ branchSetup }: PromptDispatchOptions): LaunchWorkspace {
  if (!branchSetup) return "project";
  return branchSetup.kind === "project_branch" ? "project_branch" : "worktree";
}
