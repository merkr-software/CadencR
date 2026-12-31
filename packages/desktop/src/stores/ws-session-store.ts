import { followFirstPrompt, holdFirstPrompt } from "./ws-first-prompt";
import { launchWorkspaceOf } from "./ws-launch-state";
import { createStatusSync } from "./ws-session-status-sync";
import { translateUi } from "@/lib/i18n/ui";
import { createPermissionActions } from "./ws-session-permission-actions";
import { create, type StateCreator, type StoreApi } from "zustand";
import { type PromptDispatchOptions, type WsEnvelope, createPromptSend } from "@/lib/ws-envelope";
import * as branch from "./ws-session-branch";
import type { BranchDeps } from "./ws-session-branch";
import type { StoreAccessors } from "./ws-envelope-types";
import { alwaysTracksReceipt, buildQueuedPromptPatch } from "./ws-session-store-helpers";
import {
  type SessionEntry,
  type WsSessionStore,
  createSessionEntry,
  updateSession,
} from "./ws-session-types";
import { isTurnActive } from "./ws-turn-lifecycle";
import { connectSession, forceReconnectSession } from "./ws-session-connect";
import { createHistoryActions } from "./ws-session-history-actions";
import { createWsSessionSimpleActions } from "./ws-session-simple-actions";
import { createWsSessionTransportActions } from "./ws-session-transport-actions";
import { SessionTransportRegistry } from "./ws-session-transport";
import {
  sessionPresentationEffects,
  type SessionPresentationEffects,
} from "./ws-session-presentation";
export { installSessionPresentationEffects } from "./ws-session-presentation";
export type { SessionPresentationEffects } from "./ws-session-presentation";
import { createWsSessionConfigActions } from "./ws-session-config-actions";
import { isRemoteSessionId, remoteSessionNode, sessionSocketTarget } from "./ws-session-targets";
import {
  onMachineTransportChange,
  type MachineTransportChange,
} from "@/lib/mesh/machine-transport-events";
import { sendSessionCommand, type SessionCommandSpec } from "./ws-session-commands";

export type { PermissionMode, PendingPlanApproval } from "./ws-session-types";

/** Whether the prompt waits for the agent's receipt: a follow-up sent mid-turn, or a widget's answer. */
function shouldTrackPromptReceipt(session: SessionEntry, options: PromptDispatchOptions): boolean {
  if (!session.supportsPromptReceipts || !session.serverSessionId) return false;
  return alwaysTracksReceipt(options.source) || isTurnActive(session.lifecycle);
}

type WsStoreSet = StoreApi<WsSessionStore>["setState"];
type WsStoreGet = StoreApi<WsSessionStore>["getState"];

function getSessionEntry(get: WsStoreGet, sessionId: string): SessionEntry {
  return get().sessions[sessionId] ?? createSessionEntry();
}

/** Returns false when the envelope was parked in the outbound queue instead. */
function sendRawEnvelope(ctx: StoreAccessors, sessionId: string, envelope: WsEnvelope): boolean {
  return !!ctx.get().sessions[sessionId] && ctx.transport.send(sessionId, envelope);
}

/**
 * Every open conversation of `nodeId`. Unpaired: closed, what waits to be
 * sent failing with a message that says so. Rebound: reconnected, so the
 * socket uses the machine's new address and this device's new token.
 */
function followMachineSessions(
  ctx: StoreAccessors,
  nodeId: string,
  change: MachineTransportChange,
): void {
  const sessionIds = Object.keys(ctx.get().sessions).filter(
    (sessionId) => remoteSessionNode(sessionId) === nodeId,
  );
  for (const sessionId of sessionIds) {
    if (change === "rebound") {
      forceReconnectSession(ctx, sessionId);
      // History that failed through the old address loads through the new one
      // (none yet: it would only fail again until the machine has a client).
      if (sessionSocketTarget(sessionId)) ctx.get().retryPersistedLoad(sessionId);
      continue;
    }
    ctx
      .get()
      .release(
        sessionId,
        translateUi(
          "mesh.session.unpaired",
          "This machine is no longer paired with this device: nothing more is sent to it.",
        ),
      );
  }
}

function createBranchActions(
  set: WsStoreSet,
  get: WsStoreGet,
  branchDeps: BranchDeps,
): Pick<
  WsSessionStore,
  | "rewindToMessage"
  | "forkFromMessage"
  | "resolveBranchConfirm"
  | "prefillComposer"
  | "consumeComposerPrefill"
  | "consumeForkNavigation"
> {
  return {
    rewindToMessage: (sessionId, messageId, confirmDiscard) => {
      void branch.rewindToMessage(branchDeps, sessionId, messageId, confirmDiscard);
    },
    forkFromMessage: (sessionId, messageId) => {
      void branch.forkFromMessage(branchDeps, sessionId, messageId);
    },
    resolveBranchConfirm: (confirmed) => branch.resolveBranchConfirm(branchDeps, confirmed),
    prefillComposer: (sessionId, text) => set({ composerPrefill: { sessionId, text } }),
    consumeComposerPrefill: (sessionId) => {
      if (get().composerPrefill?.sessionId === sessionId) set({ composerPrefill: null });
    },
    consumeForkNavigation: (sessionId) => {
      if (get().forkNavigation?.sessionId === sessionId) set({ forkNavigation: null });
    },
  };
}

/**
 * Send the prompt now, or hold it until it can leave. Returns the key its
 * delivery waits on — the init-queue `messageUuid`, or the envelope id when
 * the socket is down and it was parked in the outbound queue — or `null`
 * once it is on the wire.
 */
function dispatchPrompt(
  ctx: StoreAccessors,
  presentation: SessionPresentationEffects,
  sessionId: string,
  text: string,
  options: PromptDispatchOptions,
): string | null {
  const { get, set } = ctx;
  const session = getSessionEntry(get, sessionId);
  // Another machine's feature id is not this machine's: its layout and For me are not touched.
  if (session.featureId !== null && !isRemoteSessionId(sessionId)) {
    presentation.onUserPromptDispatched(session.featureId);
  }
  // The composer empties before the turn starts: what it last suggested must not
  // show again in between.
  if (session.promptSuggestion !== null) {
    set(updateSession(get(), sessionId, { promptSuggestion: null }));
  }
  // A follow-up sent before the first prompt shows asks for no branch: it does
  // not move the launch.
  const isFirst = session.blocks.length === 0 || options.projectId !== undefined;
  if (isFirst && (options.branchSetup || session.launchWorkspace === null)) {
    set(updateSession(get(), sessionId, { launchWorkspace: launchWorkspaceOf(options) }));
  }
  if (options.projectId !== undefined) {
    holdFirstPrompt(ctx.transport.ensure(sessionId), text, options.attachments);
  }
  const messageUuid = options.messageUuid ?? crypto.randomUUID();
  if (session.serverSessionId) {
    const envelope = createPromptSend(session.serverSessionId, text, {
      ...options,
      messageUuid,
      trackPromptReceipt: shouldTrackPromptReceipt(session, options),
    });
    return sendRawEnvelope(ctx, sessionId, envelope) ? null : envelope.id;
  }
  set(
    updateSession(
      get(),
      sessionId,
      buildQueuedPromptPatch(session, text, { ...options, messageUuid }),
    ),
  );
  return messageUuid;
}

function createPromptActions(
  ctx: StoreAccessors,
  presentation: SessionPresentationEffects,
): Pick<WsSessionStore, "sendPrompt" | "deliverPrompt"> {
  const { get, transport } = ctx;
  return {
    deliverPrompt(sessionId, text, options: PromptDispatchOptions = {}) {
      // Queueing onto a missing entry is a no-op, so nothing would settle it.
      if (!get().sessions[sessionId]) {
        return Promise.reject(
          new Error(
            translateUi("conversation.connection.disconnected", "The session is not connected."),
          ),
        );
      }
      const pendingKey = dispatchPrompt(ctx, presentation, sessionId, text, options);
      const delivery = pendingKey
        ? transport.ensure(sessionId).delivery.await(pendingKey)
        : Promise.resolve();
      return options.projectId === undefined
        ? delivery
        : followFirstPrompt(transport.ensure(sessionId), delivery);
    },
    sendPrompt(sessionId, text, options: PromptDispatchOptions = {}) {
      dispatchPrompt(ctx, presentation, sessionId, text, options);
    },
  };
}

function buildWsSessionStore(
  set: WsStoreSet,
  get: WsStoreGet,
  presentation: SessionPresentationEffects,
): WsSessionStore {
  const transport = new SessionTransportRegistry();
  // Global reconnect/status services must distinguish equally named sessions
  // owned by independently initialized stores, including overlapping HMR roots.
  const sourceNamespace = crypto.randomUUID();
  const sourceKey = (sessionId: string): string => `ws-session:${sourceNamespace}:${sessionId}`;
  const getSession = (sessionId: string): SessionEntry => getSessionEntry(get, sessionId);
  const sendRaw = (sessionId: string, envelope: WsEnvelope): void => {
    sendRawEnvelope(ctx, sessionId, envelope);
  };
  const ctx: StoreAccessors = { get, set, getSession, transport, presentation };
  const sendCommand = (sessionId: string, envelope: WsEnvelope, spec: SessionCommandSpec) =>
    sendSessionCommand(ctx, sessionId, envelope, spec);
  const branchDeps: BranchDeps = {
    get,
    set,
    sendRequest: (sessionId, envelope, timeoutMs) =>
      get().sendRequest(sessionId, envelope, timeoutMs),
  };
  return {
    sessions: {},
    syncSessionStatuses: createStatusSync(ctx),
    branchConfirm: null,
    composerPrefill: null,
    forkNavigation: null,
    ...createBranchActions(set, get, branchDeps),
    connect: (sessionId) => connectSession(ctx, sessionId, sourceKey(sessionId)),
    ...createWsSessionTransportActions({
      ctx,
      sendRaw,
      sourceKey,
    }),
    followMachineTransport: (nodeId, change) => followMachineSessions(ctx, nodeId, change),
    ...createWsSessionConfigActions(ctx),
    ...createPromptActions(ctx, presentation),
    ...createHistoryActions(ctx),
    ...createPermissionActions(set, get),
    ...createWsSessionSimpleActions({
      ctx,
      sendRaw,
      sendCommand,
    }),
  };
}

/** A fresh registry is allocated for every initialized store, even if this creator is reused. */
export function createWsSessionStore(
  presentation: SessionPresentationEffects,
): StateCreator<WsSessionStore> {
  return (set, get) => buildWsSessionStore(set, get, presentation);
}

export const useWsSessionStore = create<WsSessionStore>(
  createWsSessionStore(sessionPresentationEffects),
);

// The registry tells when another machine's line changes; its conversations follow.
onMachineTransportChange((nodeId, change) =>
  useWsSessionStore.getState().followMachineTransport(nodeId, change),
);
