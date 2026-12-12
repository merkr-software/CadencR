import { create } from "zustand";

/**
 * Which truncated messages the user asked to see in full, owned outside the
 * stream rows.
 *
 * Loading a large message makes its row much taller, and Virtuoso answers that
 * jump by briefly rendering an empty range and remounting every row. A request
 * held in component state died with that remount, so "Show all" flashed the
 * full content and fell straight back to the preview. Each request remembers
 * the preview it was made against: a new preview (a content revision) is a new
 * message as far as the user is concerned and starts collapsed again.
 */
interface FullContentRequestsState {
  /** `fullContentRequestKey` → the preview shown when the full content was requested. */
  requests: ReadonlyMap<string, string>;
  request: (machine: string | null, messageId: number, preview: string) => void;
  release: (machine: string | null, messageId: number) => void;
}

/**
 * A message by its machine: message ids are each machine's own database's, so
 * the same number on two machines names two messages. `machine` is null for
 * this machine's (`useMachineScope`).
 */
export function fullContentRequestKey(machine: string | null, messageId: number): string {
  return machine === null ? `local:${messageId}` : `machine:${machine}:${messageId}`;
}

export const useFullContentRequestsStore = create<FullContentRequestsState>((set) => ({
  requests: new Map(),
  request: (machine, messageId, preview) =>
    set((state) => ({
      requests: new Map(state.requests).set(fullContentRequestKey(machine, messageId), preview),
    })),
  release: (machine, messageId) =>
    set((state) => {
      const key = fullContentRequestKey(machine, messageId);
      if (!state.requests.has(key)) return state;
      const requests = new Map(state.requests);
      requests.delete(key);
      return { requests };
    }),
}));

/** The preview `messageId` of `machine` was expanded against, if it was. */
export function useRequestedPreview(
  machine: string | null,
  messageId: number | undefined,
): string | undefined {
  return useFullContentRequestsStore((state) =>
    messageId === undefined
      ? undefined
      : state.requests.get(fullContentRequestKey(machine, messageId)),
  );
}
