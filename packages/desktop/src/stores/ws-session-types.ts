import type { HistoryReadDetail } from "@/lib/history-read-error";
/**
 * Types and helpers for WebSocket session state.
 */

import type { AgentBlockData } from "@/types/agent-block";
import type { HistoryGap } from "@/types/agent-stream";
import { isCadencrPlanPresentationTool } from "@/lib/tool-call-parser";
import type { ContextUsageState, TodoItem } from "@/types/agent";
import type { PendingPermission } from "@/types/agent-permission";
import type { AgentQuestion } from "@/types/agent-question";
import type { SlashCommand } from "@/lib/slash-command";
import {
  DEFAULT_PROMPT_COMMAND_POLICY,
  type PromptCommandPolicy,
} from "@/lib/prompt-command-policy";
import type { WorktreeStatus } from "@/types/workflow";
import type { FirstPromptBranchSetup } from "@/lib/ws-envelope";
import type { StreamingState } from "./ws-message-processing";
import { createStreamingState } from "./ws-message-processing";
import type { TurnLifecycle } from "./ws-turn-lifecycle";
import { createIdleTurnLifecycle } from "./ws-turn-lifecycle";
import { DEFAULT_PROVIDER } from "../shared/models";
import type { RuntimeSelection } from "../shared/models";
import { defaultEditModeFor } from "../lib/provider-modes";
import type { PermissionMode } from "../types/permission-mode";
import type { AccessMode } from "@/types/access-mode";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import type { PromptSource, RuntimeSessionConfigSnapshot } from "@/api/generated";
import type { PersistenceStatus } from "./ws-persistence-status";
import type { SavedTodos } from "./ws-task-todos";

export type { PermissionMode };

export type SessionConfigError =
  | { kind: "provider"; message: string }
  | { kind: "timeout" }
  | { kind: "invalid" };

export interface SessionConfigState {
  boundModes: import("@/lib/workspace-provider").BoundModes | null;
  sessionConfig: RuntimeSessionConfigSnapshot | null;
  sessionConfigLoading: boolean;
  sessionConfigSupported: boolean | null;
  sessionConfigError: SessionConfigError | null;
  pendingSessionConfigId: string | null;
}

export function createSessionConfigState(): SessionConfigState {
  return {
    boundModes: null,
    sessionConfig: null,
    sessionConfigLoading: false,
    sessionConfigSupported: null,
    sessionConfigError: null,
    pendingSessionConfigId: null,
  };
}

export interface PendingPlanApproval {
  allowedPrompts?: Array<{ tool: string; prompt: string }>;
  plan?: string;
}

/** Snapshot fed into `setPersistedState` to hydrate the WS store from REST. */
export interface PersistedStatePayload {
  blocks: AgentBlockData[];
  lifecycle: TurnLifecycle;
  hasMore?: boolean;
  oldestMessageId?: number | null;
  /** Highest DB message id in this snapshot — seeds the resync cursor. */
  maxMessageId?: number | null;
  /** Mutable-content revision captured with the persisted snapshot. */
  maxContentRevision?: number | null;
  featureId?: number;
  sessionDbId?: number;
  currentProviderId?: string;
  currentSelection?: RuntimeSelection;
  currentThinkingEffort?: string;
  currentProfile?: string;
  runtimeOverrides?: {
    model: string | null;
    thinking_effort: string | null;
    fast_mode: boolean | null;
  };
  runtimeOverridesPending?: boolean;
  currentModelId?: string;
  permissionMode?: PermissionMode;
  accessMode?: AccessMode;
  runtimeProvider?: string | null;
  runtimeSessionId?: string | null;
  /** Raw `agent_sessions.pending_permission` JSON, or null. */
  pendingPermission?: unknown;
  /** Raw `agent_sessions.pending_questions` JSON, or null. */
  pendingQuestions?: unknown;
  contextUsage?: ContextUsageState | null;
  hasFileChanges?: boolean;
  savedTodos?: SavedTodos | null;
}

export interface QueuedPrompt {
  text: string;
  messageUuid: string;
  attachments?: PromptAttachmentPayload[];
  branchSetup?: FirstPromptBranchSetup;
  claudeProfile?: string;
  source?: PromptSource;
}

export interface McpServerStatus {
  name: string;
  status: string;
}

/** Provider-neutral transport health for the agent stream. */
export interface StreamHealth {
  state: "ok" | "degraded";
  /** Free-form human-readable reason; suitable for a tooltip. */
  reason?: string;
  /** `Date.now()` when the current state was entered. */
  since?: number;
}

/**
 * Explicit anchor for a message resync, supplied by the "Sync from CLI" action.
 * Bypasses the store's own (possibly stale) `sessionDbId`/cursor so only the
 * rows the backend just appended (`id > cursor`) are fetched and merged.
 */
export interface ResyncTarget {
  featureId: number;
  sessionDbId: number;
  cursor: number;
}

export function createStreamHealth(): StreamHealth {
  return { state: "ok" };
}

// ---------------------------------------------------------------------------
// Per-session state
// ---------------------------------------------------------------------------

export interface HistoryLoadFailure {
  /** A reconnect retries the unread range of this session, keeping its loaded history. */
  resyncSessionDbId?: number;
  message: HistoryReadDetail;
  retrying: boolean;
}

export interface SessionEntry extends SessionConfigState {
  runtimeOverrides?: {
    model: string | null;
    thinking_effort: string | null;
    fast_mode: boolean | null;
  };
  runtimeOverridesPending?: boolean;
  isConnected: boolean;
  isConnecting: boolean;
  serverSessionId: string;
  lifecycle: TurnLifecycle;
  streamingState: StreamingState;
  blocks: AgentBlockData[];
  /**
   * Pre-filtered subset of `blocks` excluding subagent children. Maintained
   * incrementally inside `applyMutations` so that AgentStream consumers do
   * not re-derive it from `blocks` on every streamed chunk.
   */
  rootBlocks: AgentBlockData[];
  /**
   * Map from a tool_call's `toolUseId` to its `tool_result` block. Maintained
   * incrementally so AgentBlock can inline tool results without scanning the
   * whole conversation per render.
   */
  toolResultMap: Map<string, AgentBlockData>;
  pendingPermission: PendingPermission | null;
  pendingPermissionQueue: PendingPermission[];
  pendingRequestId: string;
  /**
   * `request_id` of a permission decision that has been clicked locally and is
   * currently in flight to the backend. Null when no submission is pending.
   * Used to disable buttons and show a spinner in `ToolPermissionPrompt` so
   * the user doesn't double-submit while waiting for the ack.
   */
  submittingPermissionRequestId: string | null;
  /**
   * Session commands sent or waiting and not yet settled by a correlated
   * reply, an error, or their acknowledgement window, by `commandKind`: the
   * action (`interrupt`, `model.set`, …), or for a runtime override
   * `runtime_overrides.set:<fields>`. Drives "stopping…"-style sending states;
   * see `ws-session-commands`.
   */
  pendingCommandActions: readonly string[];
  /**
   * Settings still waiting in the outbound queue for the socket to reopen
   * (changed while disconnected), by `commandKind`: the action, or for a
   * runtime override `runtime_overrides.set:<fields>`.
   */
  queuedCommandActions: readonly string[];
  /** Stable idempotency keys retained while permission responses may be retried. */
  permissionResponseMessageUuids: Map<string, string>;
  pendingQuestions: AgentQuestion[];
  pendingQuestionToolInput: Record<string, unknown>;
  permissionMode: PermissionMode;
  accessMode: AccessMode;
  /** Mode chosen before initialization, which the service has not saved yet. */
  pendingInitPermissionMode: PermissionMode | null;
  /** Access choice made before initialization, replayed before queued prompts. */
  pendingInitAccessMode: AccessMode | null;
  currentThinkingEffort?: string;
  fastMode: boolean;
  currentProfile?: string;
  pendingPlanApproval: PendingPlanApproval | null;
  compactRequestPending: boolean;
  pendingManualCompact: boolean;
  /**
   * The session's runtime provider/model pair, or `null` while the backend has
   * not confirmed one. Written whole or not at all — no code path may update
   * one half, which is what allowed an opencode model to render under a Claude
   * provider. Never seeded: `null` renders a loading state, not a guess.
   */
  currentSelection: RuntimeSelection | null;
  runtimeSessionId: string;
  /** Confirmed by a live binding or stream, never inferred from a persisted resume id. */
  runtimeConfigReady: boolean;
  mcpServers: McpServerStatus[] | null;
  /** Why the runtime could not report its MCP servers; `mcpServers` is then empty. */
  mcpServersError: string | null;
  supportsPromptReceipts: boolean;
  promptReceiptsAtSubmission: boolean;
  persistedLoaded: boolean;
  /**
   * Why the conversation's saved history failed to load, shown in the
   * transcript with a retry; `retrying` while that retry is in flight. Null
   * once a snapshot is applied.
   */
  historyLoadFailure: HistoryLoadFailure | null;
  contextUsage: ContextUsageState | null;
  hasFileChanges: boolean;
  slashCommands: SlashCommand[];
  promptCommandPolicy: PromptCommandPolicy;
  slashCommandsLoading: boolean;
  /** Why the provider's own commands are missing from `slashCommands`. */
  slashCommandsError: string | null;
  slashCommandsKey: string | null;
  slashCommandsRequestRef: string | null;
  todos: TodoItem[];
  /** What `todos` builds on: the loaded blocks alone miss older tasks. */
  savedTodos: SavedTodos | null;
  featureTitle: string | null;
  isAutoNaming: boolean;
  worktreeStatus: WorktreeStatus;
  worktreePath: string | null;
  worktreeBranch: string | null;
  worktreeSetupOutput: string[];
  worktreeError: string | null;
  /**
   * Saved history not loaded yet, in database order (see `HistoryGap`). Each
   * is a row of the transcript that loads its messages as it nears the view.
   */
  historyGaps: HistoryGap[];
  /**
   * Highest DB message id this client has hydrated. Cursor for the
   * reconnect resync: after the socket drops (e.g. mobile sleep) we fetch
   * everything `after` this id so messages streamed while disconnected are
   * recovered. `null` until the first persisted load supplies one.
   */
  lastAppliedMessageId: number | null;
  /** Highest mutable-content revision applied by a completed REST snapshot. */
  lastAppliedContentRevision: number | null;
  featureId: number | null;
  sessionDbId: number | null;
  cwd: string | null;
  queuedPrompts: QueuedPrompt[];
  /**
   * Envelope id of the in-flight `session.init`, cleared once it is answered
   * or the socket drops. A `session.error` echoing it as `ref` means the
   * queued prompts will never be sent.
   */
  initRequestId: string | null;
  /**
   * Transport health for the agent stream (driven by
   * `session.stream_status`). Providers that do not support this stay at
   * `"ok"`. See `StreamHealth`.
   */
  streamHealth: StreamHealth;
  /** Transcript saving health; only a confirmed persistence update clears it. */
  persistenceStatus: PersistenceStatus | null;
}

export function createSessionEntry(): SessionEntry {
  return {
    isConnected: false,
    isConnecting: false,
    serverSessionId: "",
    lifecycle: createIdleTurnLifecycle(),
    streamingState: createStreamingState(),
    blocks: [],
    rootBlocks: [],
    toolResultMap: new Map(),
    pendingPermission: null,
    pendingPermissionQueue: [],
    pendingRequestId: "",
    submittingPermissionRequestId: null,
    pendingCommandActions: [],
    queuedCommandActions: [],
    permissionResponseMessageUuids: new Map(),
    pendingQuestions: [],
    pendingQuestionToolInput: {},
    permissionMode: defaultEditModeFor(DEFAULT_PROVIDER),
    accessMode: "default",
    pendingInitPermissionMode: null,
    pendingInitAccessMode: null,
    currentThinkingEffort: undefined,
    fastMode: false,
    pendingPlanApproval: null,
    compactRequestPending: false,
    pendingManualCompact: false,
    currentSelection: null,
    runtimeSessionId: "",
    runtimeConfigReady: false,
    ...createSessionConfigState(),
    currentProfile: undefined,
    mcpServers: null,
    mcpServersError: null,
    supportsPromptReceipts: false,
    promptReceiptsAtSubmission: false,
    persistedLoaded: false,
    historyLoadFailure: null,
    contextUsage: null,
    hasFileChanges: false,
    slashCommands: [],
    promptCommandPolicy: DEFAULT_PROMPT_COMMAND_POLICY,
    slashCommandsLoading: false,
    slashCommandsError: null,
    slashCommandsKey: null,
    slashCommandsRequestRef: null,
    todos: [],
    savedTodos: null,
    featureTitle: null,
    isAutoNaming: false,
    worktreeStatus: "idle",
    worktreePath: null,
    worktreeBranch: null,
    worktreeSetupOutput: [],
    worktreeError: null,
    historyGaps: [],
    lastAppliedMessageId: null,
    lastAppliedContentRevision: null,
    featureId: null,
    sessionDbId: null,
    cwd: null,
    queuedPrompts: [],
    initRequestId: null,
    streamHealth: createStreamHealth(),
    persistenceStatus: null,
  };
}

export type {
  BranchConfirmState,
  ComposerPrefill,
  ForkNavigation,
  WsSessionStore,
} from "./ws-session-store-types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export { updateSession } from "./ws-session-update";

export function markLastPlanBlock(
  blocks: AgentBlockData[],
  status: "approved" | "rejected",
): AgentBlockData[] {
  const lastIdx = blocks.findLastIndex(
    (b) =>
      b.type === "tool_call" &&
      (b.toolName === "ExitPlanMode" || isCadencrPlanPresentationTool(b.toolName)),
  );
  if (lastIdx === -1) return blocks;
  const updated = [...blocks];
  updated[lastIdx] = { ...updated[lastIdx], planApprovalStatus: status };
  return updated;
}

/** Error code of the "Connection lost while streaming. Reconnecting…" notice. */
export const WS_RECONNECTING_CODE = "WS_RECONNECTING";

/** A late history read belongs to one transcript, across reconnects but not clear/release. */
export function sameTranscript(
  current: SessionEntry | undefined,
  owner: SessionEntry,
  dbId = owner.sessionDbId,
): boolean {
  return current?.streamingState === owner.streamingState && current.sessionDbId === dbId;
}
