import type { FilterChip } from "@/lib/agents-view/agents-filter";
import type { AgentsGrid, GridSeed } from "@/lib/agents-view/agents-grid";
import type { AgentsLayout } from "@/lib/agents-view/pane-geometry";
import type { RemovedMember, StateOf } from "@/lib/agents-view/screen-members";

/** The narrowed view: what the filter keeps, in its own places. */
interface NarrowedPlaces {
  /** Null until it has settled, or without a filter. */
  filtered: readonly number[] | null;
  /** Taken off the narrowed view although they match it, until they come back as in a grid. */
  dismissed: readonly RemovedMember[];
}

export interface GridsSlice {
  /** The first one follows every agent and is always there. */
  grids: readonly AgentsGrid[];
  gridId: number;
  /** The grid shown before this one: where deleting it goes back to. */
  previousGridId: number;
  /** The user is choosing who is in the grid: the page draws its plan instead of its panes. */
  isComposing: boolean;

  showGrid: (id: number) => void;
  /** Add a grid and show it. Returns its id. */
  createGrid: (seed?: GridSeed) => number;
  /** Change a grid, and return how to undo who that brought or took off. */
  editGrid: (id: number, change: (grid: AgentsGrid) => AgentsGrid) => () => void;
  /** Delete a grid, and return how to bring it back. */
  deleteGrid: (id: number) => () => void;
  startComposing: () => void;
  stopComposing: () => void;
}

export interface PanesSlice extends NarrowedPlaces {
  /** What narrows the page, until it is cleared or the app restarts. */
  onlyForMe: boolean;
  chips: readonly FilterChip[];
  activeId: number | null;
  zoomedId: number | null;
  /** The panes of the page while it is open; empty on every other page. */
  onPage: readonly number[];

  commit: (grids: readonly AgentsGrid[], narrowed: NarrowedPlaces) => void;
  setFilter: (filter: { onlyForMe?: boolean; chips?: readonly FilterChip[] }) => void;
  /** Let go of what no longer matches the filter, and return how to put it back. */
  refilter: () => () => void;
  activate: (id: number | null) => void;
  add: (id: number) => void;
  /** Take these off, and return how to put them back exactly where they were. */
  remove: (ids: readonly number[], stateOf: StateOf) => () => void;
  swap: (a: number, b: number) => void;
  /** `leadId` is who gets the large place; without it, the pane in use. */
  setLayout: (layout: AgentsLayout, leadId?: number) => void;
  setLead: (id: number) => void;
  setZoomed: (id: number | null) => void;
  setOnPage: (ids: readonly number[]) => void;
  /** Sizes while an edge is dragged; `keepSizes` once it is let go. */
  setSizes: (sizes: { widths?: Record<number, number>; splits?: Record<number, number> }) => void;
  keepSizes: () => void;
  resetSizes: (which: "widths" | "splits") => void;
}

export interface AgentsViewState extends GridsSlice, PanesSlice {}

/** What a slice changes the store with. `keep` also saves the grids on this device. */
export interface SliceTools {
  get: () => AgentsViewState;
  set: (patch: Partial<AgentsViewState>) => void;
  keep: (patch: Partial<AgentsViewState>) => void;
}

/** The view a grid opens with: whole, on its first pane. */
export const WHOLE_VIEW: Pick<
  PanesSlice,
  "onlyForMe" | "chips" | "filtered" | "dismissed" | "zoomedId"
> = { onlyForMe: false, chips: [], filtered: null, dismissed: [], zoomedId: null };

export function currentGrid({ grids, gridId }: Pick<GridsSlice, "grids" | "gridId">): AgentsGrid {
  return grids.find((grid) => grid.id === gridId) ?? grids[0];
}

export function changeGrid(
  grids: readonly AgentsGrid[],
  id: number,
  change: (grid: AgentsGrid) => AgentsGrid,
): readonly AgentsGrid[] {
  return grids.map((grid) => (grid.id === id ? change(grid) : grid));
}
