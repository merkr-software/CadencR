/**
 * WebSocket session hook — thin wrapper over the Zustand ws-session-store.
 *
 * The store owns WebSocket connections and all per-session state so that
 * navigating away and back does NOT create a new connection.
 */

import { useEffect, useMemo } from "react";
import type { RuntimeSessionConfigSnapshot, RuntimeSessionConfigValue } from "@/api/generated";
import {
  useWsSessionStore,
  type PermissionMode,
  type PendingPlanApproval,
} from "@/stores/ws-session-store";
import type { RuntimeSelection } from "@/shared/models";
import type { PendingPermission } from "@/types/agent-permission";
import type { PermissionDecisionValue } from "@/types/agent-permission";
import type { AgentQuestion, AgentQuestionAnswers } from "@/types/agent-question";
import type { GateCloseReason, PromptDispatchOptions, SessionConfig } from "@/lib/ws-envelope";
import type { ContextUsageState } from "@/types/agent";
import type { LiveAgentStatus } from "@/types/agent";
import { turnClockFromStatus, type TurnClock } from "@/lib/turn-clock";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useSessionStatus } from "@/stores/session-status-selectors";
import type { DisplayRowMode } from "@/types/agent-stream";
import type { HistoryGapFillDirection } from "@/stores/ws-history-gaps";
import type { FillHistoryGapOptions } from "@/stores/ws-session-history-fill";
import type { AccessMode } from "@/types/access-mode";
import type { McpServerStatus, SessionConfigError } from "@/stores/ws-session-types";
import { selectRemoteSessionStatus, useRemoteStatusStore } from "@/stores/remote-status-store";
import { isRemoteSessionId, remoteSessionNode } from "@/stores/ws-session-targets";
import { retainWsSession } from "@/hooks/ws-session-retention";
import { usePersistedSessionLoader } from "@/hooks/usePersistedSessionLoader";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import {
  selectControlState,
  selectTranscriptState,
  type SessionControlState,
  type SessionTranscriptState,
} from "@/hooks/ws-session-snapshot";

export interface UseWebSocketSessionReturn extends SessionTranscriptState {
  /** The running turn's clock, from the backend status book. */
  turnClock: TurnClock | null;
  status: LiveAgentStatus;
  /** True while any backend-confirmed compaction is in progress.
   *  Manual compaction is driven by `compact.started`; runtime/auto compaction
   *  is driven by `session.compacting`. Drives the "Compacting…" indicator. */
  isCompacting: boolean;
  supportsPromptReceipts?: boolean;
  isConnected: boolean;
  sessionId: string;
  sessionDbId: number | null;
  pendingPermission: PendingPermission | null;
  pendingRequestId: string;
  /**
   * True while a decision for the currently visible permission request is in
   * flight to the backend (between click and ack). Used to show a loader and
   * disable buttons in `ToolPermissionPrompt`.
   */
  isSubmittingPermission: boolean;
  pendingQuestions: AgentQuestion[];
  respondToQuestion: (response: AgentQuestionAnswers) => void;
  /** Loads a gap's messages from the reader's side. `displayMode` sizes the
   *  rows they add to what summary/compact actually render. */
  fillHistoryGap: (
    gapId: string,
    direction: HistoryGapFillDirection,
    options?: FillHistoryGapOptions,
  ) => Promise<void>;
  /** Loads one unloaded prompt and the start of its turn (message navigator). */
  loadPromptTurn: (messageDbId: number, displayMode?: DisplayRowMode) => Promise<boolean>;

  permissionMode: PermissionMode;
  accessMode: AccessMode;
  setPermissionMode: (mode: PermissionMode) => void;
  setAccessMode: (mode: AccessMode) => void;
  pendingPlanApproval: PendingPlanApproval | null;
  approvePlan: () => void;
  requestPlanChanges: (feedback: string) => void;
  closeGate: (reason: GateCloseReason) => void;

  contextUsage: ContextUsageState | null;
  currentSelection: RuntimeSelection | null;
  currentThinkingEffort?: string;
  fastMode: boolean;
  currentProfile?: string;
  runtimeOverrides?: {
    model: string | null;
    thinking_effort: string | null;
    fast_mode: boolean | null;
  };
  runtimeOverridesPending: boolean;
  runtimeSessionId: string;
  runtimeConfigReady: boolean;
  boundModes?: import("@/lib/workspace-provider").BoundModes | null;
  sessionConfig: RuntimeSessionConfigSnapshot | null;
  sessionConfigLoading: boolean;
  sessionConfigSupported: boolean | null;
  sessionConfigError: SessionConfigError | null;
  pendingSessionConfigId: string | null;
  requestSessionConfig: () => Promise<void>;
  setSessionConfigOption: (configId: string, value: RuntimeSessionConfigValue) => Promise<void>;
  mcpServers: McpServerStatus[] | null;
  mcpServersError: string | null;
  hasFileChanges: boolean;
  setModel: (modelId: string, providerId: string) => void;
  setThinkingEffort: (thinkingEffort?: string) => void;
  setFastMode: (enabled: boolean) => Promise<void>;
  setProfile: (profile: string) => void;
  setRuntimeOverrides: (
    patch: import("@/lib/ws-envelope").RuntimeConfigOverridePatch,
  ) => Promise<void>;
  queueRuntimeOverride: (setting: import("@/lib/ws-envelope").RuntimeSettingOverride) => void;
  setProvider: (providerId: string, modelId?: string) => void;
  sendPrompt: (text: string, options?: PromptDispatchOptions) => void;
  /** `sendPrompt` that settles once the prompt is on the wire (see the store action). */
  deliverPrompt: (text: string, options?: PromptDispatchOptions) => Promise<void>;
  respondToPermission: (
    requestId: string,
    decision: PermissionDecisionValue,
    feedback?: string,
    optionId?: string,
  ) => void;
  interrupt: () => void;
  clearSession: () => void;
  compactSession: () => void;
  initSession: (config: SessionConfig) => void;
}

export interface UseWebSocketSessionOptions {
  loadPersisted?: boolean;
}

type SessionActions = Pick<
  UseWebSocketSessionReturn,
  | "fillHistoryGap"
  | "loadPromptTurn"
  | "sendPrompt"
  | "deliverPrompt"
  | "respondToPermission"
  | "respondToQuestion"
  | "interrupt"
  | "clearSession"
  | "compactSession"
  | "initSession"
  | "setProvider"
  | "setModel"
  | "setThinkingEffort"
  | "setFastMode"
  | "setProfile"
  | "setRuntimeOverrides"
  | "queueRuntimeOverride"
  | "setPermissionMode"
  | "setAccessMode"
  | "approvePlan"
  | "requestPlanChanges"
  | "closeGate"
  | "requestSessionConfig"
  | "setSessionConfigOption"
>;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/** What only the transcript view reads: it changes on every stream delta. */
export interface SessionTranscript extends SessionTranscriptState {
  /** The running turn's clock, from the backend status book. */
  turnClock: TurnClock | null;
  status: LiveAgentStatus;
}

/** The session without its transcript: stable while an answer streams. */
export type WebSocketSessionControls = Omit<UseWebSocketSessionReturn, keyof SessionTranscript> &
  Pick<SessionControlState, "hasBlocks">;

/**
 * The session's state and actions except its transcript. A workspace reads
 * it around the transcript (top bar, tabs, composer settings), so it must not
 * change with every streamed token: its fields come from a shallow-compared
 * slice of the entry that a stream delta leaves equal.
 */
export function useWebSocketSessionControls(
  sessionId: string,
  featureId?: number,
  options?: UseWebSocketSessionOptions,
): WebSocketSessionControls {
  // This session's slice only, and in a workspace kept mounted but hidden a
  // slow sample of it, re-rendering only when a control field changes.
  const state = useWorkspaceSessionSelector(sessionId, selectControlState);
  // Compaction is backend status: every device reads the same flag, and a
  // turn going idle clears it even for one that missed its end.
  const { sessionDbId } = state;
  // Each session in its own machine's book: another machine's session ids are not this one's keys.
  const remoteNode = remoteSessionNode(sessionId);
  const localDbId = isRemoteSessionId(sessionId) ? null : sessionDbId;
  const localCompacting = useSessionStatusStore((s) =>
    localDbId == null ? false : (s.bySession[localDbId]?.compacting ?? false),
  );
  const remoteCompacting = useRemoteStatusStore((s) =>
    remoteNode == null || sessionDbId == null
      ? false
      : (selectRemoteSessionStatus(s, remoteNode, sessionDbId)?.compacting ?? false),
  );
  const backendCompacting = localCompacting || remoteCompacting;

  useEffect(() => {
    const release = retainWsSession(sessionId);
    useWsSessionStore.getState().connect(sessionId);
    return release;
  }, [sessionId]);

  usePersistedSessionLoader(state, sessionId, featureId, options);
  const actions = useSessionActions(sessionId);
  return useMemo<WebSocketSessionControls>(
    () => ({
      ...state,
      isCompacting: state.pendingManualCompact || backendCompacting,
      sessionId,
      ...actions,
    }),
    [actions, backendCompacting, sessionId, state],
  );
}

/**
 * The transcript of the session and its turn status. Only the transcript view
 * should call it: everything that renders it re-renders per streamed token.
 */
export function useSessionTranscript(
  sessionId: string,
  sessionDbId: number | null,
): SessionTranscript {
  const transcript = useWorkspaceSessionSelector(sessionId, selectTranscriptState);
  // Backend-driven status (the single source of truth — see
  // `domain::session_status` on the Rust side and `session-status-store`
  // on the frontend). Snapshots omit idle sessions, so an absent entry is
  // idle; the local lifecycle is never a fallback (a persisted `paused`
  // resting state would read as a question).
  const liveEntry = useSessionStatus(sessionDbId);
  return useMemo(
    () => ({
      ...transcript,
      status: liveEntry?.status ?? "idle",
      turnClock: turnClockFromStatus(liveEntry),
    }),
    [liveEntry, transcript],
  );
}

/** Controls and transcript together, for a view that shows both (side conversation). */
export function useWebSocketSession(
  sessionId: string,
  featureId?: number,
  options?: UseWebSocketSessionOptions,
): UseWebSocketSessionReturn {
  const controls = useWebSocketSessionControls(sessionId, featureId, options);
  const transcript = useSessionTranscript(sessionId, controls.sessionDbId);
  return useMemo(() => ({ ...controls, ...transcript }), [controls, transcript]);
}

function useSessionActions(sessionId: string): SessionActions {
  return useMemo<SessionActions>(() => {
    const s = useWsSessionStore.getState();
    return {
      // The caller passes the active display mode so a page landing above the
      // reader is sized to the rows actually rendered (summary/compact collapse
      // fewer rows than the raw block count), keeping Virtuoso's
      // `firstItemIndex` aligned and the scroll from jumping.
      fillHistoryGap: (
        gapId: string,
        direction: HistoryGapFillDirection,
        options?: FillHistoryGapOptions,
      ): Promise<void> => s.fillHistoryGap(sessionId, gapId, direction, options),
      loadPromptTurn: (messageDbId: number, displayMode?: DisplayRowMode): Promise<boolean> =>
        s.loadPromptTurn(sessionId, messageDbId, displayMode),
      sendPrompt: (text: string, options?: PromptDispatchOptions): void =>
        s.sendPrompt(sessionId, text, options),
      deliverPrompt: (text: string, options?: PromptDispatchOptions): Promise<void> =>
        s.deliverPrompt(sessionId, text, options),
      respondToPermission: (
        requestId: string,
        decision: PermissionDecisionValue,
        feedback?: string,
        optionId?: string,
      ): void => s.respondToPermission(sessionId, requestId, decision, feedback, optionId),
      respondToQuestion: (response: AgentQuestionAnswers): void =>
        s.respondToQuestion(sessionId, response),
      interrupt: (): void => s.interrupt(sessionId),
      clearSession: (): void => s.clearSession(sessionId),
      compactSession: (): void => s.compactSession(sessionId),
      initSession: (config: SessionConfig): void => s.initSession(sessionId, config),
      setProvider: (providerId: string, modelId?: string): void => {
        s.setProvider(sessionId, providerId, modelId);
      },
      setModel: (modelId: string, providerId: string): void => {
        s.setModel(sessionId, modelId, providerId);
      },
      setThinkingEffort: (thinkingEffort?: string): void => {
        s.setThinkingEffort(sessionId, thinkingEffort);
      },
      setFastMode: (enabled: boolean): Promise<void> => s.setFastMode(sessionId, enabled),
      setProfile: (profile: string): void => s.setProfile(sessionId, profile),
      setRuntimeOverrides: (patch): Promise<void> => s.setRuntimeOverrides(sessionId, patch),
      queueRuntimeOverride: (setting): void => s.queueRuntimeOverride(sessionId, setting),
      setPermissionMode: (mode: PermissionMode): void => {
        s.setPermissionMode(sessionId, mode);
      },
      setAccessMode: (mode: AccessMode): void => {
        s.setAccessMode(sessionId, mode);
      },
      approvePlan: (): void => s.approvePlan(sessionId),
      requestPlanChanges: (feedback: string): void => s.requestPlanChanges(sessionId, feedback),
      closeGate: (reason: GateCloseReason): void => s.closeGate(sessionId, reason),
      requestSessionConfig: (): Promise<void> => s.requestSessionConfig(sessionId),
      setSessionConfigOption: (configId: string, value: RuntimeSessionConfigValue): Promise<void> =>
        s.setSessionConfigOption(sessionId, configId, value),
    };
  }, [sessionId]);
}
