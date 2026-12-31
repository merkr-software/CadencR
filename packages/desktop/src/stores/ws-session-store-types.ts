import type { MachineTransportChange } from "@/lib/mesh/machine-transport-events";
import type { SessionStatusEntry } from "./session-status-store";
import type { HistoryReadDetail } from "@/lib/history-read-error";
import type { AgentQuestionAnswers } from "@/types/agent-question";
import type { PermissionDecisionValue } from "@/types/agent-permission";
import type { DisplayRowMode } from "@/types/agent-stream";
import type { HistoryGapFillDirection } from "./ws-history-gaps";
import type { FillHistoryGapOptions } from "./ws-session-history-fill";
import type {
  GateCloseReason,
  PromptDispatchOptions,
  SessionConfig,
  WsEnvelope,
} from "@/lib/ws-envelope";
import type { AccessMode } from "@/types/access-mode";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import type { RuntimeSessionConfigValue } from "@/api/generated";
import type {
  PermissionMode,
  PersistedStatePayload,
  ResyncTarget,
  SessionEntry,
} from "./ws-session-types";

/** A pending dirty-worktree confirmation for a rewind, surfaced as a dialog. */
interface BranchConfirmState {
  /** Store key of the session being rewound. */
  sessionId: string;
  messageId: number;
  kind: "rewind";
  reason: string;
}

/**
 * One-shot signal to prefill a session's composer: a rewound or forked draft,
 * a guide's example, a first prompt the service refused.
 */
interface ComposerPrefill {
  /** Store key of the session whose composer should receive the text. */
  sessionId: string;
  text: string;
  attachments?: readonly PromptAttachmentPayload[];
  /** A prompt that comes back: it goes before what was typed since. Otherwise replaces it. */
  restores?: boolean;
}

/**
 * One-shot signal to navigate the originating client to a freshly-forked
 * feature. The store can't navigate, so `forkFromMessage` parks the target here
 * and the source session's `AgentSession` effect performs the navigation.
 */
interface ForkNavigation {
  /** Store key of the session that initiated the fork (only it navigates). */
  sessionId: string;
  projectId: number;
  featureId: number;
  /** Bumped each time so a repeat fork to the same feature still retriggers. */
  nonce: number;
}

export interface WsSessionStore {
  sessions: Record<string, SessionEntry>;

  /** Set while a rewind awaits the user's confirmation to discard changes. */
  branchConfirm: BranchConfirmState | null;
  /** Set to push a draft into the target session's composer, then consumed. */
  composerPrefill: ComposerPrefill | null;
  /** Set to navigate the originating client to a just-forked feature, then consumed. */
  forkNavigation: ForkNavigation | null;

  /**
   * Project a confirmed app-socket update or snapshot onto mounted conversations:
   * this machine's, or those of the machine `nodeId` whose book it is.
   */
  syncSessionStatuses: (
    previous: Readonly<Record<number, SessionStatusEntry>>,
    next: Readonly<Record<number, SessionStatusEntry>>,
    onlySessionId?: number,
    nodeId?: string,
  ) => void;
  connect: (sessionId: string) => void;
  /** Close the session's socket and stop its agent runtime. */
  disconnect: (sessionId: string) => void;
  /**
   * Close the session's socket but leave its agent runtime to the backend,
   * which stops it once it is idle with no background task still running
   * (a stopped runtime kills the task and the agent never resumes).
   * `reason`: why prompts and commands still waiting to be sent fail.
   */
  release: (sessionId: string, reason?: string) => void;
  /**
   * Another machine's line changed (`MachineTransportChange`): unpaired, its
   * conversations close and what waits to be sent there fails with a reason;
   * rebound, they reconnect through its new client and reload history that failed.
   */
  followMachineTransport: (nodeId: string, change: MachineTransportChange) => void;

  send: (sessionId: string, envelope: WsEnvelope) => void;
  initSession: (sessionId: string, config: SessionConfig) => void;
  /** Its project changed: drop the previous folder's session, so the next init opens the new one. */
  reopenInProject: (sessionId: string) => void;
  sendPrompt: (sessionId: string, text: string, options?: PromptDispatchOptions) => void;
  /**
   * `sendPrompt` that settles once the prompt is on the wire: immediately when
   * the socket takes it, otherwise after `session.initialized` or the
   * reconnect flush. Rejects when initialization fails or the session is torn
   * down first.
   */
  deliverPrompt: (
    sessionId: string,
    text: string,
    options?: PromptDispatchOptions,
  ) => Promise<void>;
  respondToPermission: (
    sessionId: string,
    requestId: string,
    decision: PermissionDecisionValue,
    feedback?: string,
    optionId?: string,
  ) => void;
  respondToQuestion: (sessionId: string, response: AgentQuestionAnswers) => void;
  interrupt: (sessionId: string) => void;
  /** The status book reports the session stopped working: a pending Stop succeeded. */
  settleInterrupt: (sessionId: string) => void;
  /** Pause the session for an OS sleep (`session.suspend`). */
  suspendForSleep: (sessionId: string) => void;
  clearSession: (sessionId: string) => void;
  /** Rewind conversation + code back to before `messageId`, in place. */
  rewindToMessage: (sessionId: string, messageId: number, confirmDiscard?: boolean) => void;
  /** Fork the conversation into a new session at `messageId` (same worktree). */
  forkFromMessage: (sessionId: string, messageId: number) => void;
  /** Resolve a pending `branchConfirm` (re-runs the rewind when confirmed). */
  resolveBranchConfirm: (confirmed: boolean) => void;
  /** Write `text` in the session's composer, now or once it is mounted. Nothing is sent. */
  prefillComposer: (sessionId: string, text: string) => void;
  /** Clear `composerPrefill` once the target composer has applied it. */
  consumeComposerPrefill: (sessionId: string) => void;
  /** Clear `forkNavigation` once the source session has navigated to the fork. */
  consumeForkNavigation: (sessionId: string) => void;
  compactSession: (sessionId: string) => void;
  /** The settings below return false when refused locally (not connected, already toasted). */
  setProvider: (sessionId: string, providerId: string, modelId?: string) => boolean;
  setModel: (sessionId: string, modelId: string, providerId: string) => boolean;
  setThinkingEffort: (sessionId: string, thinkingEffort?: string) => boolean;
  setFastMode: (sessionId: string, enabled: boolean) => Promise<void>;
  setProfile: (sessionId: string, profile: string) => void;
  /** A request: resolves once the backend answers (fast mode waits on it). */
  setRuntimeOverrides: (
    sessionId: string,
    patch: import("@/lib/ws-envelope").RuntimeConfigOverridePatch,
  ) => Promise<void>;
  /** A model or effort override, sent like `model.set`: it waits for a reconnect. */
  queueRuntimeOverride: (
    sessionId: string,
    setting: import("@/lib/ws-envelope").RuntimeSettingOverride,
  ) => void;
  setPermissionMode: (sessionId: string, mode: PermissionMode) => boolean;
  setAccessMode: (sessionId: string, mode: AccessMode) => boolean;
  /** How every command still pending on the session ends (`ws-session-commands`). */
  awaitPendingCommands: (
    sessionId: string,
  ) => Promise<import("./ws-session-transport").CommandOutcome[]>;
  approvePlan: (sessionId: string) => void;
  requestPlanChanges: (sessionId: string, feedback: string) => void;
  closeGate: (sessionId: string, reason: GateCloseReason) => void;
  requestSessionConfig: (sessionId: string) => Promise<void>;
  setSessionConfigOption: (
    sessionId: string,
    configId: string,
    value: RuntimeSessionConfigValue,
  ) => Promise<void>;

  /** Resolves with the correlated reply, or null after `timeoutMs` (default `WS_REPLY_TIMEOUT_MS`). */
  sendRequest: (sessionId: string, envelope: WsEnvelope, timeoutMs?: number) => Promise<unknown>;

  retryWorktreeSetup: (sessionId: string) => void;
  requestSlashCommands: (
    sessionId: string,
    cwd: string,
    provider: string,
    profile?: string,
  ) => void;

  /** Settle the history gate: there is no saved history to apply. */
  markPersistedLoaded: (sessionId: string) => void;
  /** Settle the history gate with a visible failure (`historyLoadFailure`). */
  failPersistedLoad: (sessionId: string, message: HistoryReadDetail) => void;
  /** Re-open the history gate so the snapshot is fetched again. */
  retryPersistedLoad: (sessionId: string) => void;
  setPersistedState: (sessionId: string, options: PersistedStatePayload) => void;
  /**
   * Apply a snapshot fetched ahead of the conversation being opened: creates
   * the entry when the session was never connected, then settles the history
   * gate (`null`: the conversation has no saved history).
   */
  hydratePersistedState: (sessionId: string, snapshot: PersistedStatePayload | null) => void;
  /**
   * Loads a history gap's messages from the reader's side, a page at a time
   * until a visible row appears or the gap closes. Rejects with the reason a
   * page failed; the gap is left as it was.
   */
  fillHistoryGap: (
    sessionId: string,
    gapId: string,
    direction: HistoryGapFillDirection,
    options?: FillHistoryGapOptions,
  ) => Promise<void>;
  /**
   * Loads one prompt sitting in unloaded history together with the start of
   * its turn (message navigator). Resolves with whether the prompt is now in
   * the transcript.
   */
  loadPromptTurn: (
    sessionId: string,
    messageDbId: number,
    displayMode?: DisplayRowMode,
  ) => Promise<boolean>;
  /**
   * Pull any messages persisted after the newest block we hold and merge them
   * in — the same catch-up path used on WS reconnect. Used after a manual
   * "Sync from CLI" appends events to the session on the backend.
   */
  refreshSessionMessages: (sessionId: string, target?: ResyncTarget) => Promise<void>;
}
