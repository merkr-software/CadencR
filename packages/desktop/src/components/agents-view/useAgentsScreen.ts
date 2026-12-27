import { useLayoutEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  inScope,
  matchesChips,
  type AgentFacts,
  type AgentsScope,
  type FilterSets,
} from "@/lib/agents-view/agents-filter";
import {
  isTidyable,
  settleFiltered,
  settleScreen,
  stillRemoved,
} from "@/lib/agents-view/screen-members";
import { isStrongAttention } from "@/lib/sidebar-attention";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import type { AgentsData } from "./useAgentsData";

export interface AgentsScreen {
  /** The conversations shown, in place order. */
  shown: readonly number[];
  activeId: number | null;
  zoomedId: number | null;
  /** Of those, the ones that wait for the user or failed. */
  calling: readonly number[];
  /** Finished and read, or no longer in the filter: what "Tidy up" takes off. */
  tidyable: readonly number[];
  counts: Readonly<Record<AgentsScope, number>>;
  isFiltered: boolean;
}

/**
 * Who is on screen right now. The places are worked out while rendering, so a
 * newcomer or a new filter shows in the same frame, then committed to the store
 * before paint.
 */
export function useAgentsScreen(data: AgentsData, sets: FilterSets): AgentsScreen {
  const state = useAgentsViewStore(
    useShallow((view) => ({
      screen: view.screen,
      added: view.added,
      removed: view.removed,
      scope: view.scope,
      chips: view.chips,
      filtered: view.filtered,
      dismissed: view.dismissed,
      activeId: view.activeId,
      zoomedId: view.zoomedId,
    })),
  );
  const { screen, added, removed, scope, chips, filtered, dismissed } = state;
  const { ids, facts, features, stateOf, isReady } = data;
  const isFiltered = scope !== "active" || chips.length > 0;

  const members = useMemo(() => {
    const current = { screen, added, removed };
    return isReady ? settleScreen(current, ids, stateOf) : current;
  }, [added, ids, isReady, removed, screen, stateOf]);
  const matching = useMatching(facts, scope, chips, sets);
  const off = useMemo(
    () => (isReady ? stillRemoved(dismissed, new Set(ids), stateOf) : dismissed),
    [dismissed, ids, isReady, stateOf],
  );
  const places = useMemo(
    () =>
      isFiltered && isReady
        ? settleFiltered(
            filtered,
            members.screen,
            ids,
            (id) => matching.has(id) && !off.some((member) => member.id === id),
            stateOf,
          )
        : null,
    [filtered, ids, isFiltered, isReady, matching, members.screen, off, stateOf],
  );
  useLayoutEffect(() => {
    if (!isReady) return;
    useAgentsViewStore.getState().commitMembers(members, { filtered: places, dismissed: off });
  }, [isReady, members, off, places]);

  const candidates = places ?? members.screen;
  const shown = useMemo(
    () =>
      candidates.every((id) => features.has(id))
        ? candidates
        : candidates.filter((id) => features.has(id)),
    [candidates, features],
  );
  usePublishPanes(shown);
  const tidyable = useMemo(
    () =>
      shown.filter((id) =>
        isFiltered
          ? !matching.has(id)
          : isTidyable({ added }, id, stateOf(id), features.get(id)?.is_pinned === true),
      ),
    [added, features, isFiltered, matching, shown, stateOf],
  );
  const calling = useMemo(
    () => shown.filter((id) => isStrongAttention(stateOf(id))),
    [shown, stateOf],
  );
  const counts = useScopeCounts(facts, chips, sets, members.screen);
  const activeId =
    state.activeId !== null && shown.includes(state.activeId) ? state.activeId : (shown[0] ?? null);
  const zoomedId = state.zoomedId !== null && shown.includes(state.zoomedId) ? activeId : null;
  return useMemo(
    () => ({ shown, activeId, zoomedId, calling, tidyable, counts, isFiltered }),
    [activeId, calling, counts, isFiltered, shown, tidyable, zoomedId],
  );
}

/** Tell the rest of the app whose requests already show here, for as long as the page is open. */
function usePublishPanes(shown: readonly number[]): void {
  useLayoutEffect(() => useAgentsViewStore.getState().setOnPage(shown), [shown]);
  useLayoutEffect(() => () => useAgentsViewStore.getState().setOnPage([]), []);
}

type Chips = ReturnType<typeof useAgentsViewStore.getState>["chips"];

function useMatching(
  facts: readonly AgentFacts[],
  scope: AgentsScope,
  chips: Chips,
  sets: FilterSets,
): ReadonlySet<number> {
  return useMemo(
    () =>
      new Set(
        facts
          .filter((agent) => inScope(agent.state, scope) && matchesChips(agent, chips, sets))
          .map((agent) => agent.id),
      ),
    [chips, facts, scope, sets],
  );
}

/**
 * What each scope button would show. "Active" counts what is on screen without
 * a filter; with one it counts every match, idle ones included, as it shows them.
 */
function useScopeCounts(
  facts: readonly AgentFacts[],
  chips: Chips,
  sets: FilterSets,
  screen: readonly number[],
): AgentsScreen["counts"] {
  return useMemo(() => {
    const matching = facts.filter((agent) => matchesChips(agent, chips, sets));
    return {
      active: chips.length > 0 ? matching.length : screen.length,
      forMe: matching.filter((agent) => inScope(agent.state, "forMe")).length,
      working: matching.filter((agent) => inScope(agent.state, "working")).length,
    };
  }, [chips, facts, screen.length, sets]);
}
