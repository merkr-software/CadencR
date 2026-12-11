import { useShallow } from "zustand/react/shallow";
import type { LiveAgentStatus, PendingKind } from "@/types/agent";
import {
  useSessionStatusStore,
  type SessionStatusEntry,
  type SessionStatusState,
} from "@/stores/session-status-store";

export function aggregateFeatureStatus(entries: readonly SessionStatusEntry[]): {
  status: LiveAgentStatus;
  kind: PendingKind | null;
} {
  let best: { status: LiveAgentStatus; kind: PendingKind | null } = {
    status: "idle",
    kind: null,
  };
  for (const e of entries) {
    if (e.status === "question") {
      if (best.status !== "question") best = { status: "question", kind: e.kind };
    } else if (e.status === "agent" && best.status === "idle") {
      best = { status: "agent", kind: null };
    }
  }
  return best;
}

/** Whether any session of `featureId` is waiting on the user. */
export function isFeatureWaiting(
  bySession: Record<number, SessionStatusEntry>,
  featureId: number,
): boolean {
  return Object.values(bySession).some(
    (entry) => entry.featureId === featureId && entry.status === "question",
  );
}

/**
 * Each feature's aggregated status (as `aggregateFeatureStatus` ranks it), in
 * `featureIds` order, from one pass over the sessions.
 */
export function aggregateFeatureStatuses(
  bySession: Record<number, SessionStatusEntry>,
  featureIds: readonly number[],
): LiveAgentStatus[] {
  const index = new Map(featureIds.map((id, position) => [id, position]));
  const statuses: LiveAgentStatus[] = featureIds.map(() => "idle");
  for (const entry of Object.values(bySession)) {
    const position = index.get(entry.featureId);
    if (position == null || statuses[position] === "question") continue;
    if (entry.status === "question" || entry.status === "agent") statuses[position] = entry.status;
  }
  return statuses;
}

/**
 * Whether the status book reflects the backend now: a connected socket has
 * delivered a snapshot. Otherwise an absent session is unknown, not idle.
 */
export function isLiveStatusKnown(
  state: Pick<SessionStatusState, "hasSnapshot" | "isConnected">,
): boolean {
  return state.isConnected && state.hasSnapshot;
}

/**
 * Whether the backend reports the session idle. The status book only holds
 * sessions that were busy or changed status during this run (snapshots omit
 * idle sessions), so an absent entry is idle, but only once a connected
 * socket has delivered a snapshot: before that, absence means "unknown".
 */
export function isSessionIdle(
  state: Pick<SessionStatusState, "bySession" | "hasSnapshot" | "isConnected">,
  sessionDbId: number,
): boolean {
  if (!isLiveStatusKnown(state)) return false;
  return (state.bySession[sessionDbId]?.status ?? "idle") === "idle";
}

const EMPTY_FEATURE_STATUS: {
  status: LiveAgentStatus;
  kind: PendingKind | null;
} = { status: "idle", kind: null };

export function useSessionStatus(sessionId: number | null | undefined): SessionStatusEntry | null {
  return useSessionStatusStore((s) =>
    sessionId == null ? null : (s.bySession[sessionId] ?? null),
  );
}

/**
 * A conversation's status in a status book (this machine's, or another
 * machine's): waiting on the user wins, then working, else idle.
 */
export function featureStatusIn(
  bySession: SessionStatusState["bySession"],
  featureId: number,
): { status: LiveAgentStatus; kind: PendingKind | null } {
  let best = EMPTY_FEATURE_STATUS;
  for (const id in bySession) {
    const entry = bySession[Number(id)];
    if (!entry) continue;
    if (entry.featureId !== featureId) continue;
    if (entry.status === "question") return { status: "question", kind: entry.kind };
    if (entry.status === "agent" && best.status === "idle") {
      best = { status: "agent", kind: null };
    }
  }
  return best;
}

/** The newest pending `request_id` of a conversation in a status book, if it waits on the user. */
export function pendingRequestIdIn(
  bySession: SessionStatusState["bySession"],
  featureId: number,
): string | null {
  let best: { requestId: string | null; seq: number } | null = null;
  for (const entry of Object.values(bySession)) {
    if (entry.featureId !== featureId || entry.status !== "question") continue;
    if (!best || entry.seq > best.seq)
      best = { requestId: entry.requestId ?? null, seq: entry.seq };
  }
  return best?.requestId ?? null;
}

export function useFeatureStatus(featureId: number | null | undefined): {
  status: LiveAgentStatus;
  kind: PendingKind | null;
} {
  return useSessionStatusStore(
    useShallow((s) =>
      featureId == null ? EMPTY_FEATURE_STATUS : featureStatusIn(s.bySession, featureId),
    ),
  );
}

export function useLiveWorkingCount(sessionIds: readonly number[]): number {
  return useSessionStatusStore((s) => {
    let count = 0;
    for (const id of sessionIds) {
      if (s.bySession[id]?.status === "agent") count++;
    }
    return count;
  });
}

/** How many sessions have an agent mid-turn (gates waiting on the user excluded). */
export function countWorkingSessions(bySession: Record<number, SessionStatusEntry>): number {
  let count = 0;
  for (const entry of Object.values(bySession)) {
    if (entry.status === "agent") count++;
  }
  return count;
}

export function useLiveTotalWorkingCount(): number {
  return useSessionStatusStore((s) => countWorkingSessions(s.bySession));
}

export function useLiveActiveSessionIds(): readonly number[] {
  return useSessionStatusStore(
    useShallow((s) => {
      const ids: number[] = [];
      for (const [k, v] of Object.entries(s.bySession)) {
        if (v.status !== "idle") ids.push(Number(k));
      }
      ids.sort((a, b) => a - b);
      return ids;
    }),
  );
}

/** How many sub-agents are currently running across `featureId`'s sessions. */
export function countFeatureRunningSubagents(
  bySession: Record<number, SessionStatusEntry>,
  featureId: number,
): number {
  let total = 0;
  for (const id in bySession) {
    const entry = bySession[Number(id)];
    if (entry && entry.featureId === featureId && entry.runningSubagents) {
      total += entry.runningSubagents;
    }
  }
  return total;
}

/** Narrow primitive selector: re-renders a sidebar row only when its own count changes. */
export function useFeatureRunningSubagentCount(featureId: number | null | undefined): number {
  return useSessionStatusStore((s) =>
    featureId == null ? 0 : countFeatureRunningSubagents(s.bySession, featureId),
  );
}

/** Sorted ids of `featureIds` whose agent is mid-turn; stable while unchanged. */
export function useBusyFeatureIds(featureIds: ReadonlySet<number>): readonly number[] {
  return useSessionStatusStore(
    useShallow((s) => {
      const busy = new Set<number>();
      for (const entry of Object.values(s.bySession)) {
        if (entry.status === "agent" && featureIds.has(entry.featureId)) busy.add(entry.featureId);
      }
      return [...busy].sort((a, b) => a - b);
    }),
  );
}

/** The earliest running turn's start among `featureId`'s sessions (server clock), if any. */
export function useFeatureTurnStartedAt(featureId: number): number | null {
  return useSessionStatusStore((s) => {
    let started: number | null = null;
    for (const entry of Object.values(s.bySession)) {
      if (entry.featureId !== featureId || entry.status !== "agent") continue;
      const at = entry.turnStartedAtMs ?? null;
      if (at != null && (started == null || at < started)) started = at;
    }
    return started;
  });
}
