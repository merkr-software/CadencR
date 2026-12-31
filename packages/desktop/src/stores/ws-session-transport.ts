import type { WsConnection } from "@/lib/ws-connection";
import type { WsEnvelope } from "@/lib/ws-envelope";
import type { HeldPrompt } from "./ws-first-prompt";
import type { SessionCommandSpec } from "./ws-session-commands";
import {
  createPromptDeliveryTracker,
  sessionClosedBeforeDelivery,
} from "./ws-session-prompt-delivery";

/** How long a correlated reply may take before a request gives up on it. */
export const WS_REPLY_TIMEOUT_MS = 10_000;

/** A session command awaiting its correlated reply (see `ws-session-commands`). */
export interface PendingSessionCommand {
  envelope: WsEnvelope;
  spec: SessionCommandSpec;
  /** Still in the outbound queue, waiting for the socket to reopen. */
  queued: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Told how the command ended (`awaitPendingCommands`). */
  waiters: Array<(outcome: CommandOutcome) => void>;
}

/**
 * How a tracked command ended: the backend took it (a reply, or silence
 * through its window), a newer one of its kind replaced it while it waited,
 * the backend refused it, or the socket dropped before it was answered.
 */
/**
 * How a session command ended: answered with success (`confirmed`), replaced
 * by a newer one of its kind (`superseded`), refused (`refused`), lost with
 * the socket or the session (`unconfirmed`), or unanswered when its window
 * closed (`silent`: success for the store, but not a confirmation).
 */
export type CommandOutcome = "confirmed" | "superseded" | "refused" | "unconfirmed" | "silent";

interface FlushHooks {
  onSent: (envelopeId: string) => void;
}

export interface SessionTransport {
  conn: WsConnection | null;
  /** A scheduled frame owns just this burst. Removing the transport discards it. */
  pendingDeltas?: { payloads: unknown[]; flush: () => void };
  pendingWsRequests: Map<string, (payload: unknown) => void>;
  pendingCommands: Map<string, PendingSessionCommand>;
  outboundQueue: WsEnvelope[];
  /** Reconnect registry key of this session's socket (`lib/ws-reconnect`). */
  reconnectKey: string | null;
  delivery: ReturnType<typeof createPromptDeliveryTracker>;
  /** The first prompts, until the transcript shows one (`ws-first-prompt`). */
  firstPrompts: HeldPrompt[];
}

/** Mutable transport resources belong to one store, outside observable state. */
export class SessionTransportRegistry {
  private readonly sessions = new Map<string, SessionTransport>();

  get(sessionId: string): SessionTransport | undefined {
    return this.sessions.get(sessionId);
  }

  ensure(sessionId: string): SessionTransport {
    let transport = this.sessions.get(sessionId);
    if (!transport) {
      transport = {
        conn: null,
        pendingWsRequests: new Map(),
        pendingCommands: new Map(),
        outboundQueue: [],
        reconnectKey: null,
        delivery: createPromptDeliveryTracker(),
        firstPrompts: [],
      };
      this.sessions.set(sessionId, transport);
    }
    return transport;
  }

  /** A request can wait for reconnect, but must never execute after its timeout. */
  request(
    sessionId: string,
    envelope: WsEnvelope,
    timeoutMs = WS_REPLY_TIMEOUT_MS,
  ): Promise<unknown> {
    const transport = this.ensure(sessionId);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        transport.pendingWsRequests.delete(envelope.id);
        this.unqueue(sessionId, envelope.id);
        resolve(null);
      }, timeoutMs);
      transport.pendingWsRequests.set(envelope.id, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      this.send(sessionId, envelope);
    });
  }

  resolveRequest(sessionId: string, ref: string, payload: unknown): boolean {
    const requests = this.get(sessionId)?.pendingWsRequests;
    const callback = requests?.get(ref);
    if (!requests || !callback) return false;
    requests.delete(ref);
    callback(payload);
    return true;
  }

  /** Failed requests must never execute later as stale queued side effects. */
  rejectPendingRequests(sessionId: string): void {
    const transport = this.get(sessionId);
    if (!transport?.pendingWsRequests.size) return;
    const requestIds = new Set(transport.pendingWsRequests.keys());
    const callbacks = [...transport.pendingWsRequests.values()];
    transport.pendingWsRequests.clear();
    for (let i = transport.outboundQueue.length - 1; i >= 0; i -= 1) {
      if (requestIds.has(transport.outboundQueue[i].id)) transport.outboundQueue.splice(i, 1);
    }
    for (const callback of callbacks) callback(null);
  }

  /** Returns false when the envelope was parked until the next open. */
  send(sessionId: string, envelope: WsEnvelope): boolean {
    const transport = this.ensure(sessionId);
    if (transport.conn?.sendJson(envelope)) return true;
    transport.outboundQueue.push(envelope);
    return false;
  }

  /** Take a queued envelope back out; true when it was still waiting. */
  unqueue(sessionId: string, envelopeId: string): boolean {
    const queue = this.get(sessionId)?.outboundQueue;
    const index = queue?.findIndex((envelope) => envelope.id === envelopeId) ?? -1;
    if (index === -1) return false;
    queue?.splice(index, 1);
    return true;
  }

  /** Replay the outbound queue, in order, as far as the socket takes it. */
  flush(sessionId: string, hooks?: FlushHooks): void {
    const transport = this.get(sessionId);
    if (!transport?.conn) return;
    const queue = transport.outboundQueue;
    let sent = 0;
    while (sent < queue.length && transport.conn.sendJson(queue[sent])) sent += 1;
    const flushed = queue.splice(0, sent).map((envelope) => envelope.id);
    transport.delivery.settle(flushed);
    for (const envelopeId of flushed) hooks?.onSent(envelopeId);
  }

  /** `reason`: why prompts still waiting to be sent fail (default: the session closed). */
  remove(sessionId: string, reason: string = sessionClosedBeforeDelivery()): void {
    const transport = this.get(sessionId);
    if (!transport) return;
    this.rejectPendingRequests(sessionId);
    transport.outboundQueue.splice(0);
    for (const command of transport.pendingCommands.values()) {
      clearTimeout(command.timer);
      // A step waiting on it (a first prompt) must not wait forever.
      for (const waiter of command.waiters.splice(0)) waiter("unconfirmed");
    }
    transport.pendingCommands.clear();
    transport.delivery.fail(reason);
    // Remove ownership before closing: synchronous or late callbacks are stale.
    this.sessions.delete(sessionId);
    transport.conn?.close();
    transport.conn = null;
  }
}
