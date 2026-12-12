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

/**
 * A status change of another machine's session that this device may notify:
 * a gate opening, or a turn ending. The same transitions this machine's book
 * notifies (`notifyTransition`), with what dedupes them across reconnects.
 */
export interface RemoteStatusTransition {
  sessionId: number;
  featureId: number;
  prevStatus: LiveAgentStatus | undefined;
  nextStatus: LiveAgentStatus;
  /** The update ended a failed turn. */
  failed: boolean;
  /** The open gate's request, while `nextStatus` is `question`. */
  requestId: string | null;
  /**
   * The request the session waited on before, while `prevStatus` is
   * `question`: a different one means another gate replaced it.
   */
  prevRequestId: string | null;
  /** The turn's server-stamped start: the turn that ended, or the one the gate pauses. */
  turnStartedAtMs: number | null;
}

type TransitionsListener = (nodeId: string, transitions: readonly RemoteStatusTransition[]) => void;
let transitionsListener: TransitionsListener | null = null;

/**
 * What the app does with another machine's transitions (notify them), set by
 * the composition root (`installSessionIntegration`) so the machine sockets
 * never load the presentation layer. Returns the uninstall.
 */
export function installRemoteTransitionsListener(listener: TransitionsListener): () => void {
  if (transitionsListener) throw new Error("Remote status transitions already have a listener");
  transitionsListener = listener;
  return () => {
    if (transitionsListener === listener) transitionsListener = null;
  };
}

/**
 * Apply one of a machine's `session_status.*` envelopes; returns the
 * transitions it made, which the installed listener also receives.
 */
export function applyRemoteStatusEnvelope(
  nodeId: string,
  action: string,
  payload: Record<string, unknown>,
): RemoteStatusTransition[] {
  const book = useRemoteStatusStore.getState().byMachine[nodeId] ?? EMPTY_BOOK;
  const result = nextBook(book, action, payload);
  if (!result) return [];
  if (result.book !== book) {
    useRemoteStatusStore.setState((state) => ({
      byMachine: { ...state.byMachine, [nodeId]: result.book },
    }));
  }
  if (result.transitions.length > 0) transitionsListener?.(nodeId, result.transitions);
  return result.transitions;
}

interface BookChange {
  book: MachineStatusBook;
  transitions: RemoteStatusTransition[];
}

function nextBook(
  book: MachineStatusBook,
  action: string,
  payload: Record<string, unknown>,
): BookChange | null {
  if (action === "session_status.snapshot") {
    const bySession = applySnapshot({ ...book.bySession }, payload, book.epoch);
    const { seq, epoch } = snapshotCursor(payload);
    // A restarted machine has a fresh book: its restored gates are reported
    // again. The notifier still shows a request it already showed only once.
    const restarted = epoch != null && book.epoch != null && epoch !== book.epoch;
    const transitions = openedGates(restarted ? {} : book.bySession, bySession);
    const next = { epoch, snapshotSeq: seq, bySession, byFeature: featureStatuses(bySession) };
    return { book: next, transitions };
  }
  if (action === "session_status.update") {
    const result = applyUpdate({ ...book.bySession }, payload, book.snapshotSeq);
    const transitions: RemoteStatusTransition[] = [];
    if (result.sessionId != null && result.featureId != null && result.nextStatus && result.entry) {
      const previous = book.bySession[result.sessionId];
      transitions.push({
        sessionId: result.sessionId,
        featureId: result.featureId,
        prevStatus: result.prevStatus,
        nextStatus: result.nextStatus,
        failed: result.failed,
        requestId: result.entry.requestId ?? null,
        prevRequestId: previous?.requestId ?? null,
        turnStartedAtMs: result.entry.turnStartedAtMs ?? previous?.turnStartedAtMs ?? null,
      });
    }
    if (!result.next) return { book, transitions };
    const next = { ...book, bySession: result.next, byFeature: featureStatuses(result.next) };
    return { book: next, transitions };
  }
  return null;
}

/**
 * Gates a snapshot shows that the book did not: opened while the socket was
 * down, including one that replaced the request the book last saw.
 */
function openedGates(
  before: Readonly<Record<number, SessionStatusEntry>>,
  after: Readonly<Record<number, SessionStatusEntry>>,
): RemoteStatusTransition[] {
  const transitions: RemoteStatusTransition[] = [];
  for (const [id, entry] of Object.entries(after)) {
    const previous = before[Number(id)];
    if (entry.status !== "question") continue;
    const requestId = entry.requestId ?? null;
    const prevRequestId = previous?.requestId ?? null;
    if (previous?.status === "question" && requestId === prevRequestId) continue;
    transitions.push({
      sessionId: Number(id),
      featureId: entry.featureId,
      prevStatus: previous?.status,
      nextStatus: "question",
      failed: false,
      requestId,
      prevRequestId,
      turnStartedAtMs: entry.turnStartedAtMs ?? null,
    });
  }
  return transitions;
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
