import { useLayoutEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  matchesChips,
  type AgentFacts,
  type FilterChip,
  type FilterSets,
} from "@/lib/agents-view/agents-filter";
import { settleGrids, type AgentsGrid } from "@/lib/agents-view/agents-grid";
import {
  isTidyable,
  settleFiltered,
  stillRemoved,
  type StateOf,
} from "@/lib/agents-view/screen-members";
import { isStrongAttention, needsUser } from "@/lib/sidebar-attention";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { currentGrid, type AgentsViewState } from "@/stores/agents-view-types";
import type { AgentsData } from "./useAgentsData";

export interface GridTab {
  id: number;
  name: string;
  count: number;
  /** Of those, the ones that wait for the user or failed. */
  calling: number;
}

export interface AgentsScreen {
  grid: AgentsGrid;
  tabs: readonly GridTab[];
  /** The conversations shown, in place order. */
  shown: readonly number[];
  activeId: number | null;
  zoomedId: number | null;
  /** Of those, the ones that wait for the user or failed. */
  calling: readonly number[];
  /** Finished and read, or no longer in the filter: what "Tidy up" takes off. */
  tidyable: readonly number[];
  /** How many "For me" keeps. */
  forMe: number;
  isFiltered: boolean;
}

const NOBODY: readonly number[] = [];

/**
 * Who is on screen right now. The places are worked out while rendering, so a
 * newcomer or a new filter shows in the same frame, then committed to the store
 * before paint. Every grid moves on, not only the one shown: their tabs count
 * who calls from there.
 */
export function useAgentsScreen(data: AgentsData, sets: FilterSets): AgentsScreen {
  const view = useAgentsViewStore(
    useShallow((state) => ({
      grids: state.grids,
      gridId: state.gridId,
      isComposing: state.isComposing,
      onlyForMe: state.onlyForMe,
      chips: state.chips,
      filtered: state.filtered,
      dismissed: state.dismissed,
      activeId: state.activeId,
      zoomedId: state.zoomedId,
    })),
  );
  const { chips, onlyForMe, gridId } = view;
  const { ids, agents, features, stateOf, isReady } = data;
  const isFiltered = onlyForMe || chips.length > 0;

  const grids = useMemo(
    () => (isReady ? settleGrids(view.grids, { ids, agents, stateOf }) : view.grids),
    [agents, ids, isReady, stateOf, view.grids],
  );
  const grid = currentGrid({ grids, gridId });
  const candidates = useCandidates(data, grid.screen, chips, sets);
  const matching = useMemo(
    () =>
      onlyForMe ? new Set([...candidates].filter((id) => needsUser(stateOf(id)))) : candidates,
    [candidates, onlyForMe, stateOf],
  );
  const places = useNarrowedPlaces(data, grids, isFiltered ? matching : null, grid.screen, view);

  const all = places ?? grid.screen;
  const shown = useMemo(
    () => (all.every((id) => features.has(id)) ? all : all.filter((id) => features.has(id))),
    [all, features],
  );
  usePublishPanes(view.isComposing ? NOBODY : shown);
  const { picked } = grid;
  const tidyable = useMemo(
    () =>
      shown.filter((id) =>
        isFiltered
          ? !matching.has(id)
          : isTidyable({ picked }, id, stateOf(id), features.get(id)?.is_pinned === true),
      ),
    [features, isFiltered, matching, picked, shown, stateOf],
  );
  const calling = useMemo(
    () => shown.filter((id) => isStrongAttention(stateOf(id))),
    [shown, stateOf],
  );
  const forMe = useMemo(
    () => [...candidates].filter((id) => needsUser(stateOf(id))).length,
    [candidates, stateOf],
  );
  const tabs = useGridTabs(grids, stateOf);
  const activeId =
    view.activeId !== null && shown.includes(view.activeId) ? view.activeId : (shown[0] ?? null);
  const zoomedId = view.zoomedId !== null && shown.includes(view.zoomedId) ? activeId : null;
  return useMemo(
    () => ({ grid, tabs, shown, activeId, zoomedId, calling, tidyable, forMe, isFiltered }),
    [activeId, calling, forMe, grid, isFiltered, shown, tabs, tidyable, zoomedId],
  );
}

/** Tell the rest of the app whose requests already show here, for as long as the page is open. */
function usePublishPanes(shown: readonly number[]): void {
  useLayoutEffect(() => useAgentsViewStore.getState().setOnPage(shown), [shown]);
  useLayoutEffect(
    () => () => {
      const state = useAgentsViewStore.getState();
      state.setOnPage(NOBODY);
      state.stopComposing();
    },
    [],
  );
}

/** Who can be shown: the grid's agents, or every match of the find field's filter. */
function useCandidates(
  { facts }: AgentsData,
  screen: readonly number[],
  chips: readonly FilterChip[],
  sets: FilterSets,
): ReadonlySet<number> {
  return useMemo(() => {
    if (chips.length === 0) return new Set(screen);
    const matches = (agent: AgentFacts): boolean => matchesChips(agent, chips, sets);
    return new Set(facts.filter(matches).map((agent) => agent.id));
  }, [chips, facts, screen, sets]);
}

/** The places of the narrowed view, committed with the grids; null without a filter. */
function useNarrowedPlaces(
  { ids, stateOf, isReady }: AgentsData,
  grids: readonly AgentsGrid[],
  matching: ReadonlySet<number> | null,
  screen: readonly number[],
  { filtered, dismissed }: Pick<AgentsViewState, "filtered" | "dismissed">,
): readonly number[] | null {
  const off = useMemo(
    () => (isReady ? stillRemoved(dismissed, new Set(ids), stateOf) : dismissed),
    [dismissed, ids, isReady, stateOf],
  );
  const places = useMemo(
    () =>
      matching && isReady
        ? settleFiltered(
            filtered,
            screen,
            ids,
            (id) => matching.has(id) && !off.some((member) => member.id === id),
            stateOf,
          )
        : null,
    [filtered, ids, isReady, matching, off, screen, stateOf],
  );
  useLayoutEffect(() => {
    if (!isReady) return;
    useAgentsViewStore.getState().commit(grids, { filtered: places, dismissed: off });
  }, [grids, isReady, off, places]);
  return places;
}

function useGridTabs(grids: readonly AgentsGrid[], stateOf: StateOf): readonly GridTab[] {
  return useMemo(
    () =>
      grids.map(({ id, name, screen }) => ({
        id,
        name,
        count: screen.length,
        calling: screen.filter((agent) => isStrongAttention(stateOf(agent))).length,
      })),
    [grids, stateOf],
  );
}
