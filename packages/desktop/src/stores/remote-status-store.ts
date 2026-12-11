import { create } from "zustand";
import type { LiveAgentStatus } from "@/types/agent";
import type { SessionStatusEntry } from "@/stores/session-status-store";
import { applySnapshot, applyUpdate, snapshotCursor } from "@/stores/session-status-reducers";
import { aggregateFeatureStatuses, pendingRequestIdIn } from "@/stores/session-status-selectors";

/** One machine's status book, as its app socket sends it. */
interface MachineStatusBook {
  epoch: number | null;
  snapshotSeq: number;
  /** By that machine's session id: ids of another database, never mixed with local ones. */
  bySession: Readonly<Record<number, SessionStatusEntry>>;
  /** Each conversation's most urgent status, idle ones left out: what rows read. */
  byFeature: Readonly<Record<number, LiveAgentStatus>>;
}

interface RemoteStatusState {
  byMachine: Readonly<Record<string, MachineStatusBook>>;
}

const EMPTY_BOOK: MachineStatusBook = { epoch: null, snapshotSeq: 0, bySession: {}, byFeature: {} };

/**
 * Live agent status of other machines' sessions. The same wire contract and
 * reducers as this machine's book (`session-status-store`), one book per
 * machine: session ids from two machines may be equal and must never meet.
 * Written only from a machine's `session_status.*` envelopes.
 */
export const useRemoteStatusStore = create<RemoteStatusState>(() => ({ byMachine: {} }));

export function applyRemoteStatusEnvelope(
  nodeId: string,
  action: string,
  payload: Record<string, unknown>,
): void {
  const book = useRemoteStatusStore.getState().byMachine[nodeId] ?? EMPTY_BOOK;
  const next = nextBook(book, action, payload);
  if (!next) return;
  useRemoteStatusStore.setState((state) => ({ byMachine: { ...state.byMachine, [nodeId]: next } }));
}

function nextBook(
  book: MachineStatusBook,
  action: string,
  payload: Record<string, unknown>,
): MachineStatusBook | null {
  if (action === "session_status.snapshot") {
    const bySession = applySnapshot({ ...book.bySession }, payload, book.epoch);
    const { seq, epoch } = snapshotCursor(payload);
    return { epoch, snapshotSeq: seq, bySession, byFeature: featureStatuses(bySession) };
  }
  if (action === "session_status.update") {
    const result = applyUpdate({ ...book.bySession }, payload, book.snapshotSeq);
    if (!result.next) return null;
    return { ...book, bySession: result.next, byFeature: featureStatuses(result.next) };
  }
  return null;
}

function featureStatuses(
  bySession: Record<number, SessionStatusEntry>,
): Record<number, LiveAgentStatus> {
  const featureIds = [...new Set(Object.values(bySession).map((entry) => entry.featureId))];
  const statuses = aggregateFeatureStatuses(bySession, featureIds);
  const byFeature: Record<number, LiveAgentStatus> = {};
  featureIds.forEach((featureId, index) => {
    if (statuses[index] !== "idle") byFeature[featureId] = statuses[index];
  });
  return byFeature;
}

/** Forget a machine's book (unpaired, or its socket is gone for good). */
export function dropRemoteStatus(nodeId: string): void {
  useRemoteStatusStore.setState((state) => {
    if (!(nodeId in state.byMachine)) return state;
    const byMachine = { ...state.byMachine };
    delete byMachine[nodeId];
    return { byMachine };
  });
}

/**
 * A conversation's status on its machine: its most urgent session's. A
 * primitive, so a row selecting it re-renders only when it changes.
 */
export function selectRemoteFeatureStatus(
  state: RemoteStatusState,
  nodeId: string,
  featureId: number,
): LiveAgentStatus {
  return state.byMachine[nodeId]?.byFeature[featureId] ?? "idle";
}

/** A session's entry on its machine, for the conversation view. */
export function selectRemoteSessionStatus(
  state: RemoteStatusState,
  nodeId: string,
  sessionDbId: number | null,
): SessionStatusEntry | undefined {
  if (sessionDbId === null) return undefined;
  return state.byMachine[nodeId]?.bySession[sessionDbId];
}

/** The newest pending request id of a conversation on its machine, if it waits on the user. */
export function selectRemotePendingRequestId(
  state: RemoteStatusState,
  nodeId: string,
  featureId: number,
): string | null {
  const book = state.byMachine[nodeId];
  return book ? pendingRequestIdIn(book.bySession, featureId) : null;
}
