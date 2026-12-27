import { create } from "zustand";
import {
  ACTIVE_GRID_ID,
  newGrid,
  savedGridsSchema,
  type AgentsGrid,
} from "@/lib/agents-view/agents-grid";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import { gridsSlice } from "./agents-view-grids";
import { panesSlice } from "./agents-view-panes";
import { currentGrid, type AgentsViewState, type GridsSlice } from "./agents-view-types";

const STORAGE_KEY = "cadencr.agents-view";

const NO_SAVED_GRIDS = { gridId: ACTIVE_GRID_ID, grids: [newGrid(ACTIVE_GRID_ID)] };

type SavedGrids = Pick<GridsSlice, "grids" | "gridId">;

function readSaved(): SavedGrids {
  // Loaded by code that also runs without a browser, such as the status handlers.
  if (typeof window === "undefined") return NO_SAVED_GRIDS;
  return (
    readLocalJson(STORAGE_KEY, savedGridsSchema, () =>
      translateUi(
        "agents.view.storage.reset",
        "The saved layout of the Agents page could not be read. It starts over.",
      ),
    ) ?? NO_SAVED_GRIDS
  );
}

function save({ grids, gridId }: SavedGrids): void {
  writeLocalJson(STORAGE_KEY, { gridId, grids }, () =>
    translateUi("agents.view.storage.failed", "Could not save the layout of the Agents page"),
  );
}

/** The Agents page: its grids, kept on this device, and what it shows of the current one. */
export const useAgentsViewStore = create<AgentsViewState>((set, get) => {
  const keep = (patch: Partial<AgentsViewState>): void => {
    set(patch);
    save(get());
  };
  const tools = { get, set, keep };
  return {
    ...readSaved(),
    previousGridId: ACTIVE_GRID_ID,
    ...gridsSlice(tools),
    ...panesSlice(tools),
  };
});

/** Read one thing of the grid shown. */
export function useCurrentGrid<T>(select: (grid: AgentsGrid) => T): T {
  return useAgentsViewStore((state) => select(currentGrid(state)));
}

/** Whether the Agents page is open with this conversation as the pane in use. */
export function isPaneInUse(id: number): boolean {
  const { onPage, activeId } = useAgentsViewStore.getState();
  return activeId === id && onPage.includes(id);
}
