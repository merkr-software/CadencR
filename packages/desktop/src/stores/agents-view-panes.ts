import { removeAll, revertMembers, type AgentsGrid } from "@/lib/agents-view/agents-grid";
import {
  addToScreen,
  putBackInPlace,
  swapPlaces,
  type StateOf,
} from "@/lib/agents-view/screen-members";
import {
  changeGrid,
  currentGrid,
  WHOLE_VIEW,
  type AgentsViewState,
  type PanesSlice,
  type SliceTools,
} from "./agents-view-types";

const NOBODY: readonly number[] = [];

/** Who becomes active when `id` leaves: the pane that takes its place, else the last one. */
function activeAfter(state: AgentsViewState, leaving: readonly number[]): number | null {
  const { activeId } = state;
  if (activeId === null || !leaving.includes(activeId)) return activeId;
  const shown = state.filtered ?? currentGrid(state).screen;
  const index = shown.indexOf(activeId);
  const stays = (id: number): boolean => !leaving.includes(id);
  return shown.slice(index + 1).find(stays) ?? shown.slice(0, index).findLast(stays) ?? null;
}

function isSameFilter(a: AgentsViewState, b: AgentsViewState): boolean {
  return a.gridId === b.gridId && a.onlyForMe === b.onlyForMe && a.chips === b.chips;
}

/** What taking `ids` off the grid shown changes. */
function takenOff(
  state: AgentsViewState,
  ids: readonly number[],
  stateOf: StateOf,
): Partial<AgentsViewState> {
  const { filtered, dismissed, zoomedId } = state;
  return {
    grids: changeGrid(state.grids, state.gridId, (grid) => removeAll(grid, ids, stateOf)),
    filtered: filtered?.filter((id) => !ids.includes(id)) ?? null,
    dismissed: filtered
      ? [...dismissed, ...ids.map((id) => ({ id, state: stateOf(id) }))]
      : dismissed,
    activeId: activeAfter(state, ids),
    zoomedId: zoomedId !== null && ids.includes(zoomedId) ? null : zoomedId,
  };
}

/** What undoing it changes: `ids` go back where they were, whatever moved since. */
function putBack(
  before: AgentsViewState,
  after: AgentsViewState,
  now: AgentsViewState,
  ids: readonly number[],
): Partial<AgentsViewState> {
  return {
    // One already off the grid, taken off a narrowed view, stays off the grid.
    grids: changeGrid(now.grids, before.gridId, (grid) =>
      revertMembers(grid, currentGrid(before), currentGrid(after)),
    ),
    filtered:
      before.filtered && now.filtered && isSameFilter(before, now)
        ? putBackInPlace(now.filtered, before.filtered, ids)
        : now.filtered,
    dismissed: now.dismissed.filter((one) => !ids.includes(one.id)),
  };
}

/** The panes of the grid shown: which, where, how large, and what narrows them. */
export function panesSlice({ get, set, keep }: SliceTools): PanesSlice {
  const edit = (
    change: (grid: AgentsGrid) => AgentsGrid,
    patch: Partial<AgentsViewState> = {},
  ): void => keep({ ...patch, grids: changeGrid(get().grids, get().gridId, change) });
  return {
    ...WHOLE_VIEW,
    activeId: null,
    onPage: NOBODY,

    commit: (grids, { filtered, dismissed }) => {
      const state = get();
      if (filtered !== state.filtered || dismissed !== state.dismissed) {
        set({ filtered, dismissed });
      }
      if (grids !== state.grids) keep({ grids });
    },
    setFilter: ({ onlyForMe = get().onlyForMe, chips = get().chips }) =>
      set({ ...WHOLE_VIEW, onlyForMe, chips }),
    refilter: () => {
      const before = get();
      set({ filtered: null });
      return () => {
        const now = get();
        if (!before.filtered || !isSameFilter(before, now)) return;
        set({ filtered: [...new Set([...before.filtered, ...(now.filtered ?? [])])] });
      };
    },
    activate: (id) =>
      set({
        activeId: id,
        // The enlarged pane is the one the user works in: moving on moves it.
        zoomedId: get().zoomedId === null ? null : id,
      }),
    add: (id) => {
      const { filtered, dismissed } = get();
      edit((grid) => addToScreen(grid, id), {
        filtered: filtered && !filtered.includes(id) ? [...filtered, id] : filtered,
        dismissed: dismissed.filter((other) => other.id !== id),
      });
    },
    remove: (ids, stateOf) => {
      const before = get();
      keep(takenOff(before, ids, stateOf));
      const after = get();
      return () => keep(putBack(before, after, get(), ids));
    },
    swap: (a, b) => {
      const { filtered } = get();
      edit(
        (grid) => ({
          ...grid,
          screen: swapPlaces(grid.screen, a, b),
          leadId: grid.leadId === a ? b : grid.leadId === b ? a : grid.leadId,
        }),
        { filtered: filtered && swapPlaces(filtered, a, b) },
      );
    },
    setLayout: (layout, leadId = get().activeId ?? undefined) =>
      edit(
        (grid) => ({ ...grid, layout, leadId: layout === "lead" ? (leadId ?? null) : grid.leadId }),
        { zoomedId: null },
      ),
    setLead: (id) => edit((grid) => ({ ...grid, leadId: id }), { activeId: id }),
    setZoomed: (id) => set({ zoomedId: id, activeId: id ?? get().activeId }),
    setOnPage: (ids) => set({ onPage: ids.length === 0 ? NOBODY : ids }),
    setSizes: ({ widths, splits }) =>
      set({
        grids: changeGrid(get().grids, get().gridId, (grid) => ({
          ...grid,
          widths: { ...grid.widths, ...widths },
          splits: { ...grid.splits, ...splits },
        })),
      }),
    keepSizes: () => keep({}),
    resetSizes: (which) => edit((grid) => ({ ...grid, [which]: {} })),
  };
}
