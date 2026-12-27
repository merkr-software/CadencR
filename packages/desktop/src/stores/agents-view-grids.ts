import {
  ACTIVE_GRID_ID,
  isBlankGrid,
  newGrid,
  revertMembers,
  type AgentsGrid,
} from "@/lib/agents-view/agents-grid";
import { changeGrid, WHOLE_VIEW, type GridsSlice, type SliceTools } from "./agents-view-types";

type GridList = Pick<GridsSlice, "grids" | "gridId" | "previousGridId">;

/** The pane each grid was left on, to come back to it. */
type ActivePanes = Map<number, number | null>;

/** Leave the current grid for `id`: its name is settled, and a blank one goes. */
function moveTo(state: GridList, id: number): GridList {
  const { gridId, previousGridId } = state;
  const grids = state.grids
    .filter((grid) => grid.id === id || !isBlankGrid(grid))
    .map((grid) =>
      grid.id === gridId && grid.isAutoNamed && grid.name !== ""
        ? { ...grid, isAutoNamed: false }
        : grid,
    );
  const isLeaving = id !== gridId && grids.some((grid) => grid.id === gridId);
  return { grids, gridId: id, previousGridId: isLeaving ? gridId : previousGridId };
}

/** Where to go once the grid shown is gone. */
function fallbackId({ grids, previousGridId }: Omit<GridList, "gridId">): number {
  return grids.some((grid) => grid.id === previousGridId) ? previousGridId : ACTIVE_GRID_ID;
}

/** The grids of the page: making, choosing, changing and deleting them. */
export function gridsSlice({
  get,
  set,
  keep,
}: SliceTools): Omit<GridsSlice, "grids" | "gridId" | "previousGridId"> {
  const activePanes: ActivePanes = new Map();
  // The number of a deleted grid is not given again: undoing brings that grid back.
  let lastId = ACTIVE_GRID_ID;
  const show = (next: GridList): void => {
    const { gridId, activeId } = get();
    if (next.gridId === gridId) return keep(next);
    activePanes.set(gridId, activeId);
    keep({ ...next, ...WHOLE_VIEW, activeId: activePanes.get(next.gridId) ?? null });
  };
  return {
    isComposing: false,

    showGrid: (id) => {
      const state = get();
      if (!state.grids.some((grid) => grid.id === id)) return;
      if (id === state.gridId) set(WHOLE_VIEW);
      else show(moveTo(state, id));
    },
    createGrid: (seed) => {
      const { grids, ...list } = get();
      lastId = Math.max(lastId, ...grids.map((grid) => grid.id)) + 1;
      const id = lastId;
      show(moveTo({ ...list, grids: [...grids, newGrid(id, seed)] }, id));
      return id;
    },
    editGrid: (id, change) => {
      const find = (): AgentsGrid | undefined => get().grids.find((grid) => grid.id === id);
      const before = find();
      keep({ grids: changeGrid(get().grids, id, change) });
      const after = find();
      return () => {
        if (!before || !after) return;
        keep({ grids: changeGrid(get().grids, id, (now) => revertMembers(now, before, after)) });
      };
    },
    deleteGrid: (id) => {
      const before = get();
      const index = before.grids.findIndex((grid) => grid.id === id);
      const deleted = before.grids[index];
      if (!deleted || id === ACTIVE_GRID_ID) return () => undefined;
      lastId = Math.max(lastId, id);
      const { gridId, previousGridId } = before;
      const left = { grids: before.grids.filter((grid) => grid !== deleted), previousGridId };
      set({ isComposing: false });
      show({ ...left, gridId: id === gridId ? fallbackId(left) : gridId });
      return () => {
        const now = get();
        if (now.grids.some((grid) => grid.id === id)) return;
        show(moveTo({ ...now, grids: now.grids.toSpliced(index, 0, deleted) }, id));
      };
    },
    startComposing: () => set({ ...WHOLE_VIEW, isComposing: true }),
    stopComposing: () => {
      const state = get();
      if (!state.isComposing) return;
      set({ isComposing: false });
      const grid = state.grids.find((candidate) => candidate.id === state.gridId);
      const isGone = grid !== undefined && isBlankGrid(grid);
      show(moveTo(state, isGone ? fallbackId(state) : state.gridId));
    },
  };
}
