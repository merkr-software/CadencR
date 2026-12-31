import {
  createDestroy,
  createSessionInit,
  type SessionConfig,
  type WsEnvelope,
} from "@/lib/ws-envelope";
import { retireSocket } from "@/lib/ws-lifecycle";
import type { StoreAccessors } from "./ws-envelope-types";
import { reopenedSessionPatch } from "./ws-first-prompt";
import type { SessionEntry, WsSessionStore } from "./ws-session-types";
import { updateSession } from "./ws-session-types";
import { reportUnsentCommands } from "./ws-session-commands";

type TransportActions = Pick<
  WsSessionStore,
  "disconnect" | "release" | "send" | "sendRequest" | "initSession" | "reopenInProject"
>;

interface TransportActionDeps {
  ctx: StoreAccessors;
  sendRaw: (sessionId: string, envelope: WsEnvelope) => void;
  sourceKey: (sessionId: string) => string;
}

export function createWsSessionTransportActions(deps: TransportActionDeps): TransportActions {
  const { ctx, sendRaw, sourceKey } = deps;
  const { get, set } = ctx;

  function closeSession(sessionId: string, stopRuntime: boolean, reason?: string): void {
    retireSocket(sourceKey(sessionId));
    const session = get().sessions[sessionId];
    const transport = ctx.transport.get(sessionId);
    if (stopRuntime && session?.serverSessionId) {
      transport?.conn?.sendJson(createDestroy(session.serverSessionId));
    }
    if (reason !== undefined) reportUnsentCommands(ctx, sessionId, reason);
    ctx.transport.remove(sessionId, reason);

    const { [sessionId]: _, ...rest } = get().sessions;
    set({ sessions: rest });
  }

  return {
    disconnect: (sessionId: string) => closeSession(sessionId, true),
    release: (sessionId: string, reason?: string) => closeSession(sessionId, false, reason),

    send: sendRaw,

    sendRequest(sessionId, envelope, timeoutMs) {
      return get().sessions[sessionId]
        ? ctx.transport.request(sessionId, envelope, timeoutMs)
        : Promise.resolve(null);
    },

    reopenInProject(sessionId: string) {
      const session = get().sessions[sessionId];
      if (session) {
        set(updateSession(get(), sessionId, reopenedSessionPatch(session)));
        for (const held of ctx.transport.get(sessionId)?.firstPrompts ?? []) held.reopened = true;
      }
    },

    initSession(sessionId: string, config: SessionConfig) {
      const sessionPatch: Partial<SessionEntry> = {};
      if (config.cwd) {
        sessionPatch.cwd = config.cwd;
      }
      if (config.featureId) {
        sessionPatch.featureId = config.featureId;
      }
      // Selection arrives via the `initialized` envelope — no optimistic write.
      if (config.thinkingEffort) {
        sessionPatch.currentThinkingEffort = config.thinkingEffort;
      }
      const envelope = createSessionInit(config);
      sessionPatch.initRequestId = envelope.id;
      set(updateSession(get(), sessionId, sessionPatch));
      sendRaw(sessionId, envelope);
    },
  };
}
