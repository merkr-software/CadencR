import { statusSyncPatch, type StatusSyncEntry } from "./session-status-patch";
import { flushStreamDeltas } from "./ws-delta-coalescer";
import type { StoreAccessors } from "./ws-envelope-types";
import type { WsSessionStore } from "./ws-session-types";
import { remoteSessionNode } from "./ws-session-targets";
import { patchSessionEntry } from "./ws-session-update";

const IDLE_ENTRY: StatusSyncEntry = { status: "idle", kind: null };

/** Snapshots omit idle sessions. Only infer an end for a previously busy one. */
function confirmedStatus(
  previous?: StatusSyncEntry,
  next?: StatusSyncEntry,
): StatusSyncEntry | null {
  if (next) return next;
  return previous && previous.status !== "idle" ? IDLE_ENTRY : null;
}

/**
 * The app socket can settle a turn before the conversation socket sends its end.
 * A book describes one machine's conversations (`nodeId`, or this machine's
 * when absent): ids of two machines never meet.
 */
export function createStatusSync(ctx: StoreAccessors): WsSessionStore["syncSessionStatuses"] {
  return (previous, next, onlySessionId, nodeId) => {
    const targets = [];
    for (const [id, session] of Object.entries(ctx.get().sessions)) {
      const dbId = session.sessionDbId;
      if (dbId == null || (onlySessionId != null && dbId !== onlySessionId)) continue;
      if (remoteSessionNode(id) !== (nodeId ?? null)) continue;
      const entry = confirmedStatus(previous[dbId], next[dbId]);
      const stopped =
        entry?.status !== "agent" && session.pendingCommandActions.includes("interrupt");
      if (!entry && !stopped) continue;
      if (entry && entry.status !== "agent") flushStreamDeltas(ctx, id);
      targets.push({ id, dbId, entry, stopped });
    }

    // Read after *all* flushes. Publishing a pre-flush copy here loses the
    // tail of another conversation settled by the same snapshot.
    const { sessions } = ctx.get();
    let updated: WsSessionStore["sessions"] | undefined;
    for (const { id, dbId, entry } of targets) {
      const current = sessions[id];
      if (!entry || current?.sessionDbId !== dbId) continue;
      const patch = statusSyncPatch(current, entry, previous[dbId]);
      if (!patch) continue;
      updated ??= { ...sessions };
      updated[id] = patchSessionEntry(current, patch);
    }
    if (updated) ctx.set({ sessions: updated });
    // Stop has no success reply. The status book confirms it.
    for (const { id, dbId, stopped } of targets) {
      if (stopped && ctx.get().sessions[id]?.sessionDbId === dbId) ctx.get().settleInterrupt(id);
    }
  };
}
