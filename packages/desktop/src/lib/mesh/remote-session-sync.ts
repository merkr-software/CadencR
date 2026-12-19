import type { SessionStatusEntry } from "@/stores/session-status-store";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import { useWsSessionStore } from "@/stores/ws-session-store";

type Book = Readonly<Record<number, SessionStatusEntry>>;
const NO_SESSIONS: Book = {};

/**
 * Keep this device's view of another machine's sessions in step with that
 * machine's status book, as this machine's are with its own.
 */
export function syncRemoteSessions(nodeId: string, previous: Book, next: Book): void {
  useWsSessionStore.getState().syncSessionStatuses(previous, next, undefined, nodeId);
}

/**
 * Follow every machine's status book from the app's composition root, so the
 * machine sockets (`MachineLink`) never load the conversation stores.
 */
export function installRemoteSessionSync(): () => void {
  return useRemoteStatusStore.subscribe((state, previousState) => {
    const nodeIds = new Set([
      ...Object.keys(state.byMachine),
      ...Object.keys(previousState.byMachine),
    ]);
    for (const nodeId of nodeIds) {
      const before = previousState.byMachine[nodeId]?.bySession ?? NO_SESSIONS;
      const after = state.byMachine[nodeId]?.bySession ?? NO_SESSIONS;
      if (after !== before) syncRemoteSessions(nodeId, before, after);
    }
  });
}
