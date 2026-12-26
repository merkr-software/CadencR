/**
 * Where a conversation's first turn runs and how far getting it there is: the
 * steps the launch graph draws. Live events win over the feature's saved
 * settings, which tell the same story after a reload or on another device.
 */
import { hasPendingWorktreeChoice } from "@/lib/default-worktree-mode";
import type { SessionLaunchState } from "@/stores/ws-launch-state";
import type { WorktreeStatus } from "@/types/workflow";
import { parseRecordedSetupRun, type WorktreeSetupRun } from "./setup-run";

export type LaunchStepState = "pending" | "active" | "done" | "error";

export interface LaunchCommand {
  text: string;
  state: LaunchStepState;
}

export interface LaunchSetup {
  /** `pending`: the worktree the commands run in is not there yet. */
  state: LaunchStepState;
  commands: readonly LaunchCommand[];
  /** The command under way, or the one that failed: 1 for the first. */
  position: number;
  /** Server clock; null for a run that was not recorded. */
  startedAtMs: number | null;
  durationMs: number | null;
  error: string | null;
}

/** The working copy the agent starts in. */
export interface LaunchPlace {
  kind: "worktree" | "project_branch" | "project";
  ready: boolean;
  /** Why the worktree could not be made; the agent did not start. */
  error: string | null;
  /** The branch it was forked from; null when it was not, or not known yet. */
  base: string | null;
  branch: string | null;
  /** The worktree attaches to a branch that already existed. */
  reused: boolean;
  setup: LaunchSetup | null;
}

type Settings = Readonly<Partial<Record<string, string>>>;

/** The part of a session the plan reads. */
export type LaunchSource = Omit<SessionLaunchState, "worktreePath" | "worktreeSetupOutput">;

/** The saved setup step as a live status; older rows used other names. */
function recordedWorktreeStatus(settings: Settings): WorktreeStatus {
  switch (settings.worktree_setup_step) {
    case "ready":
    case "done":
      return "ready";
    case "setup_running":
    case "setup":
      return "setup_running";
    case "setup_error":
    case "error":
      return "setup_error";
    case "created":
      return "created";
    case "creating":
    case "naming":
    case "named":
      return "creating";
    default:
      // A branch alone is only a name: it is saved before the worktree is made.
      return settings.worktree_path ? "ready" : "idle";
  }
}

/** The status reported live, else the saved one. */
export function currentWorktreeStatus(
  live: WorktreeStatus | undefined,
  settings: Settings,
): WorktreeStatus {
  return live === undefined || live === "idle" ? recordedWorktreeStatus(settings) : live;
}

/** The project's setup commands, one per line: what a new worktree will run. */
export function plannedSetup(setting: string | null | undefined): readonly string[] {
  return (setting ?? "").split("\n").filter((line) => line.trim() !== "");
}

/**
 * `planned` are the commands a new worktree will run. Drawn from the start,
 * they push nothing down when they begin.
 */
export function launchPlace(
  source: LaunchSource | null,
  settings: Settings,
  planned: readonly string[] = [],
): LaunchPlace {
  const status = currentWorktreeStatus(source?.worktreeStatus, settings);
  if (status !== "idle") return worktreePlace(status, source, settings, planned);
  if (source?.projectBranch || source?.launchWorkspace === "project_branch") {
    return projectBranchPlace(source, settings);
  }
  // Where another device sent the prompt, only the saved choice tells.
  const waiting = source?.launchWorkspace
    ? source.launchWorkspace === "worktree"
    : hasPendingWorktreeChoice(settings);
  return {
    kind: waiting ? "worktree" : "project",
    ready: !waiting,
    error: null,
    base: null,
    branch: null,
    reused: false,
    setup: waiting ? pendingSetup(planned) : null,
  };
}

function worktreePlace(
  status: WorktreeStatus,
  source: LaunchSource | null,
  settings: Settings,
  planned: readonly string[],
): LaunchPlace {
  const live = source !== null && source.worktreeStatus !== "idle" ? source : null;
  const beforeSetup = live !== null && (status === "creating" || status === "created");
  return {
    kind: "worktree",
    ready: status !== "creating" && status !== "create_error",
    error: status === "create_error" ? (source?.worktreeError ?? "") : null,
    base: settings.worktree_forked_from ?? source?.worktreeBase ?? null,
    // A provisional branch is renamed once the conversation has its name,
    // which updates the settings only.
    branch: settings.worktree_branch ?? source?.worktreeBranch ?? null,
    reused: source?.worktreeReused ?? false,
    setup: beforeSetup ? pendingSetup(planned) : launchSetup(status, live, settings),
  };
}

function projectBranchPlace({ projectBranch }: LaunchSource, settings: Settings): LaunchPlace {
  // Saved once made: a dropped connection may have missed the event.
  const name = projectBranch?.name ?? settings.feature_branch ?? null;
  return {
    kind: "project_branch",
    ready: projectBranch?.created || name !== null,
    error: null,
    base: projectBranch?.base ?? null,
    branch: name,
    reused: false,
    setup: null,
  };
}

function pendingSetup(commands: readonly string[]): LaunchSetup | null {
  if (commands.length === 0) return null;
  return {
    state: "pending",
    commands: commands.map((text) => ({ text, state: "pending" })),
    position: 1,
    startedAtMs: null,
    durationMs: null,
    error: null,
  };
}

/** The live run, unless the settings hold the same one with its end. */
function currentRun(live: WorktreeSetupRun | null, recorded: WorktreeSetupRun | null) {
  if (!live || !recorded) return live ?? recorded;
  const ended = live.endedAtMs === null && recorded.startedAtMs === live.startedAtMs;
  return ended ? recorded : live;
}

const SETUP_STATES: Partial<Record<WorktreeStatus, "active" | "done" | "error">> = {
  setup_running: "active",
  ready: "done",
  setup_error: "error",
};

function launchSetup(
  status: WorktreeStatus,
  live: LaunchSource | null,
  settings: Settings,
): LaunchSetup | null {
  const state = SETUP_STATES[status];
  if (!state) return null;
  const run = currentRun(
    live?.worktreeSetupRun ?? null,
    parseRecordedSetupRun(settings.worktree_setup_run),
  );
  // Ready without a run: the project has no setup commands.
  if (state === "done" && !run) return null;
  const commands = run?.commands ?? [];
  // The shell starts before the first command is echoed: never less than 0.
  const reached = Math.max(live?.worktreeSetupReached ?? 0, run?.reached ?? 0, 0);
  return {
    state,
    commands: commands.map((text, index) => ({ text, state: commandState(state, index, reached) })),
    position: reached + 1,
    startedAtMs: run?.startedAtMs ?? null,
    durationMs: run?.endedAtMs != null ? Math.max(0, run.endedAtMs - run.startedAtMs) : null,
    error:
      state === "error" ? (live?.worktreeError ?? settings.worktree_setup_error ?? null) : null,
  };
}

function commandState(
  setup: "active" | "done" | "error",
  index: number,
  reached: number,
): LaunchStepState {
  if (setup === "done" || index < reached) return "done";
  return index === reached ? setup : "pending";
}

/** What the agent is doing before its first word. */
export type LaunchAgentStage = "waiting" | "starting" | "reading" | "thinking";

export function launchAgentStage({
  place,
  promptReceived,
  thinking,
}: {
  place: LaunchPlace;
  promptReceived: boolean;
  thinking: boolean;
}): LaunchAgentStage {
  if (thinking) return "thinking";
  if (promptReceived) return "reading";
  return place.ready ? "starting" : "waiting";
}

/** Whether the launch leaves a line in the transcript: it made this conversation's worktree. */
export function leavesLaunchRecord(place: LaunchPlace): boolean {
  return place.kind === "worktree" && place.ready && (place.base !== null || place.setup !== null);
}

export interface CommandWindow {
  /** Finished commands folded above the ones shown. */
  before: number;
  shown: readonly LaunchCommand[];
  /** Commands to come folded below them. */
  after: number;
}

/** Rows a long list takes, the ones that count folded commands included. */
const COMMAND_ROWS = 6;

/** The commands around the one under way: a long list always takes as many rows. */
export function commandWindow({ commands, position }: LaunchSetup): CommandWindow {
  const total = commands.length;
  if (total <= COMMAND_ROWS) return { before: 0, shown: commands, after: 0 };
  // The command before the current one stays in view. Folding a single
  // command would not save its row.
  const first = position - 2;
  const before = first < 2 ? 0 : Math.min(first, total - COMMAND_ROWS + 1);
  const atEdge = before === 0 || before === total - COMMAND_ROWS + 1;
  const shown = commands.slice(before, before + COMMAND_ROWS - (atEdge ? 1 : 2));
  return { before, shown, after: total - before - shown.length };
}
