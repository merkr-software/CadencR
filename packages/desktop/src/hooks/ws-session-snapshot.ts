/**
 * The two slices of a session entry its views read. A stream delta replaces
 * the transcript (blocks, row offsets, gaps, lifecycle) and nothing else, so
 * the controls slice stays the same object through a whole streamed answer:
 * the workspace around the transcript does not re-render per token.
 */
import type { AgentBlockData } from "@/types/agent-block";
import type { HistoryGap } from "@/types/agent-stream";
import { NO_HISTORY_GAPS } from "@/stores/ws-history-gaps";
import type { SessionEntry } from "@/stores/ws-session-types";
import { liveWorktreeStatus } from "@/stores/ws-launch-state";
import {
  type TurnLifecycle,
  createIdleTurnLifecycle,
  isTurnInProgress,
} from "@/stores/ws-turn-lifecycle";

const NO_BLOCKS: AgentBlockData[] = [];
const NO_TOOL_RESULTS = new Map<string, AgentBlockData>();
const IDLE_LIFECYCLE: TurnLifecycle = createIdleTurnLifecycle();
const NO_QUESTIONS: SessionEntry["pendingQuestions"] = [];

/** What the transcript renders: replaced on every stream delta. */
export interface SessionTranscriptState {
  blocks: AgentBlockData[];
  /** Pre-filtered subset of `blocks` excluding subagent children, maintained
   *  incrementally by the store so AgentStream avoids re-deriving it on
   *  every chunk. */
  rootBlocks: AgentBlockData[];
  /** Map from a tool_call's `toolUseId` to its `tool_result` block, also
   *  maintained incrementally by the store. */
  toolResultMap: Map<string, AgentBlockData>;
  /** Saved history not loaded yet: each gap is a row of the transcript. */
  historyGaps: HistoryGap[];
  lifecycle: TurnLifecycle;
}

export function selectTranscriptState(entry: SessionEntry | undefined): SessionTranscriptState {
  return {
    blocks: entry?.blocks ?? NO_BLOCKS,
    rootBlocks: entry?.rootBlocks ?? NO_BLOCKS,
    toolResultMap: entry?.toolResultMap ?? NO_TOOL_RESULTS,
    historyGaps: entry?.historyGaps ?? NO_HISTORY_GAPS,
    lifecycle: entry?.lifecycle ?? IDLE_LIFECYCLE,
  };
}

/** Everything else the session views read: unchanged by a stream delta. */
export function selectControlState(entry: SessionEntry | undefined) {
  return {
    /** The transcript is not empty (the first prompt has been sent or loaded). */
    hasBlocks: (entry?.blocks.length ?? 0) > 0,
    pendingManualCompact: entry?.pendingManualCompact ?? false,
    supportsPromptReceipts: entry?.serverSessionId ? entry.supportsPromptReceipts : undefined,
    isConnected: entry?.isConnected ?? false,
    serverSessionId: entry?.serverSessionId ?? "",
    persistedLoaded: entry?.persistedLoaded ?? false,
    sessionDbId: entry?.sessionDbId ?? null,
    pendingPermission: entry?.pendingPermission ?? null,
    pendingRequestId: entry?.pendingRequestId ?? "",
    // Scope the boolean to the currently visible request so a stale clear
    // never lights up the spinner on the next queued permission.
    isSubmittingPermission:
      entry?.submittingPermissionRequestId != null &&
      entry.submittingPermissionRequestId ===
        (entry.pendingPermission?.requestId ?? entry.pendingRequestId),
    pendingQuestions: entry?.pendingQuestions ?? NO_QUESTIONS,
    permissionMode: entry?.permissionMode ?? "acceptEdits",
    accessMode: entry?.accessMode ?? "default",
    pendingPlanApproval: entry?.pendingPlanApproval ?? null,
    contextUsage: entry?.contextUsage ?? null,
    currentSelection: entry?.currentSelection ?? null,
    currentThinkingEffort: entry?.currentThinkingEffort,
    fastMode: entry?.fastMode ?? false,
    currentProfile: entry?.currentProfile,
    runtimeOverrides: entry?.runtimeOverrides,
    runtimeOverridesPending: entry?.runtimeOverridesPending ?? false,
    runtimeSessionId: entry?.runtimeSessionId ?? "",
    runtimeConfigReady: entry?.runtimeConfigReady ?? false,
    boundModes: entry?.boundModes ?? null,
    sessionConfig: entry?.sessionConfig ?? null,
    sessionConfigLoading: entry?.sessionConfigLoading ?? false,
    sessionConfigSupported: entry?.sessionConfigSupported ?? null,
    sessionConfigError: entry?.sessionConfigError ?? null,
    pendingSessionConfigId: entry?.pendingSessionConfigId ?? null,
    mcpServers: entry?.mcpServers ?? null,
    mcpServersError: entry?.mcpServersError ?? null,
    hasFileChanges: entry?.hasFileChanges ?? false,
  };
}

export type SessionControlState = ReturnType<typeof selectControlState>;

/**
 * What the workspace around a conversation reads of its session (top bar,
 * init, slash commands, todos, plugin tabs). Each field is `undefined` while
 * the store has no entry for the session.
 */
export function selectWorkspaceSessionState(entry: SessionEntry | undefined) {
  return {
    isNewConversation:
      entry && isNewConversation(entry.blocks.length, entry.historyLoadFailure != null),
    sessionDbId: entry?.sessionDbId,
    serverSessionId: entry?.serverSessionId,
    currentSelection: entry?.currentSelection,
    persistedLoaded: entry?.persistedLoaded,
    pendingInitPermissionMode: entry?.pendingInitPermissionMode,
    /** Prompts wait for `session.initialized` (sent from a card before init). */
    hasQueuedPrompts: (entry?.queuedPrompts.length ?? 0) > 0,
    initRequestId: entry?.initRequestId,
    worktreeStatus: entry && liveWorktreeStatus(entry, isTurnInProgress(entry.lifecycle)),
    worktreePath: entry?.worktreePath,
    worktreeBranch: entry?.worktreeBranch,
    slashCommands: entry?.slashCommands,
    slashCommandsLoading: entry?.slashCommandsLoading,
    slashCommandsError: entry?.slashCommandsError,
    promptCommandPolicy: entry?.promptCommandPolicy,
    todos: entry?.todos,
  };
}

export type WorkspaceSessionState = ReturnType<typeof selectWorkspaceSessionState>;

/**
 * Whether the transcript holds nothing but errors: before its first prompt, a
 * conversation can only show why its session did not open.
 */
export function holdsOnlyErrors(entry: SessionEntry | undefined): boolean {
  return entry?.blocks.every((block) => block.type === "error") ?? true;
}

/** `useIsNewConversation` outside React, for a conversation in its project. */
export function isNewConversation(blockCount: number, historyFailed: boolean): boolean {
  return blockCount === 0 && !historyFailed;
}
