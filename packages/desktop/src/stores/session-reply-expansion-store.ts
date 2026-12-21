import { create } from "zustand";
import { blockMessageDbId } from "@/stores/ws-message-identity";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * Which long session replies the reader opened in full, owned outside the
 * stream rows: Virtuoso remounts rows whose height jumps or that scroll away,
 * and a fold held in component state would close again under the reader.
 */
interface SessionReplyExpansionState {
  expanded: ReadonlySet<string>;
  setExpanded: (key: string, expanded: boolean) => void;
}

/** A reply by its machine: message ids belong to each machine's own database. */
export function sessionReplyKey(machine: string | null, block: AgentBlockData): string {
  return `${machine ?? "local"}:${blockMessageDbId(block) ?? block.id}`;
}

export const useSessionReplyExpansionStore = create<SessionReplyExpansionState>((set) => ({
  expanded: new Set(),
  setExpanded: (key, expanded) =>
    set((state) => {
      if (state.expanded.has(key) === expanded) return state;
      const next = new Set(state.expanded);
      if (expanded) next.add(key);
      else next.delete(key);
      return { expanded: next };
    }),
}));
