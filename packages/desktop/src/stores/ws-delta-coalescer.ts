/**
 * Per-animation-frame coalescing of agent stream deltas, bounded when no
 * frame comes (see `MAX_PENDING_STREAM_DELTAS`).
 *
 * Every `session.message` envelope arrives in its own microtask, so React 18
 * auto-batching never merges them: a fast token stream would force one
 * store-notify → render commit per envelope (dozens per second). This buffers
 * the `session.message` payloads and applies the whole burst in a single
 * `handleMessageBatch` (one `set()`) per frame.
 *
 * Ordering guarantee: only `session.message` deltas are buffered. Every other
 * envelope (permissions, lifecycle, errors, initialized) must flush the pending
 * buffer first (see `flushStreamDeltas` calls in the store's `onMessage`) so a
 * non-delta envelope never overtakes the deltas that preceded it.
 */

import type { StoreAccessors } from "./ws-envelope-types";
import { handleMessageBatch } from "./ws-message-envelope-handler";
import { scheduleDeltaFlush } from "./ws-delta-scheduler";

/**
 * Most deltas one session may hold between flushes. A flush normally comes
 * within a frame (or `DELTA_FLUSH_FALLBACK_MS` with no frames), but a hidden
 * window's timers are throttled: past this many, the buffer is applied at once
 * so memory stays bounded whatever the scheduler does. Far above a frame's
 * worth, so a painting page never hits it.
 */
export const MAX_PENDING_STREAM_DELTAS = 512;

/** Schedule once per burst, even if a throttled window hits the cap repeatedly. */
export function bufferStreamDelta(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const transport = ctx.transport.get(sessionId);
  if (!transport) return;
  const pending = transport.pendingDeltas;
  if (pending) {
    pending.payloads.push(payload);
    if (pending.payloads.length >= MAX_PENDING_STREAM_DELTAS) {
      const batch = pending.payloads;
      pending.payloads = [];
      handleMessageBatch(ctx, sessionId, batch);
    }
    return;
  }

  // Compare callbacks so a throttled frame cannot retain an already drained
  // payload array or consume the next burst after release or an eager flush.
  const flush = () => {
    if (ctx.transport.get(sessionId)?.pendingDeltas?.flush === flush)
      flushStreamDeltas(ctx, sessionId);
  };
  transport.pendingDeltas = { payloads: [payload], flush };
  scheduleDeltaFlush(flush);
}

/** Drain before any event that can overtake these tokens, including app-socket gates and idle. */
export function flushStreamDeltas(ctx: StoreAccessors, sessionId: string): void {
  const transport = ctx.transport.get(sessionId);
  const pending = transport?.pendingDeltas;
  if (!transport || !pending) return;
  transport.pendingDeltas = undefined;
  if (pending.payloads.length) handleMessageBatch(ctx, sessionId, pending.payloads);
}
