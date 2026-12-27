import { create } from "zustand";
import { z } from "zod";
import { translateUi } from "@/lib/i18n/ui";
import type { AgentsScope, FilterChip } from "@/lib/agents-view/agents-filter";
import { AGENTS_LAYOUTS, type AgentsLayout } from "@/lib/agents-view/pane-geometry";
import {
  addToScreen,
  putBackInPlace,
  removeFromScreen,
  swapPlaces,
  type RemovedMember,
  type ScreenMembers,
  type StateOf,
} from "@/lib/agents-view/screen-members";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import type { AttentionState } from "@/lib/sidebar-attention";

const STORAGE_KEY = "cadencr.agents-view";

const idsSchema = z.array(z.number().int());
// JSON object keys are strings; the ids they stand for are read back as such.
const sizesSchema = z.record(z.coerce.number().int(), z.number().positive().finite());

const removedSchema = z.object({
  id: z.number().int(),
  state: z.enum(["waiting", "failed", "working", "unread", "idle"]),
});

const savedSchema = z.object({
  screen: idsSchema,
  added: idsSchema,
  removed: z.array(removedSchema),
  layout: z.enum(AGENTS_LAYOUTS),
  leadId: z.number().int().nullable(),
  widths: sizesSchema,
  splits: sizesSchema,
});

/** What the page keeps on this device: who is on screen, where, and how large. */
type SavedAgentsView = z.infer<typeof savedSchema>;

const NO_SAVED_VIEW: SavedAgentsView = {
  screen: [],
  added: [],
  removed: [],
  layout: "grid",
  leadId: null,
  widths: {},
  splits: {},
};

const NOBODY: readonly number[] = [];

export interface AgentsViewState extends ScreenMembers {
  layout: AgentsLayout;
  leadId: number | null;
  widths: Readonly<Record<number, number>>;
  splits: Readonly<Record<number, number>>;
  /** What narrows the page, until it is cleared or the app restarts. */
  scope: AgentsScope;
  chips: readonly FilterChip[];
  /** The places of the narrowed view; null until it has settled, or without a filter. */
  filtered: readonly number[] | null;
  /** Taken off the narrowed view although they match it, until they come back as on the screen. */
  dismissed: readonly RemovedMember[];
  activeId: number | null;
  zoomedId: number | null;
  /** The panes of the page while it is open; empty on every other page. */
  onPage: readonly number[];

  commitMembers: (
    members: ScreenMembers,
    narrowed: Pick<AgentsViewState, "filtered" | "dismissed">,
  ) => void;
  setFilter: (filter: { scope?: AgentsScope; chips?: readonly FilterChip[] }) => void;
  /** Let go of what no longer matches the filter, and return how to put it back. */
  refilter: () => () => void;
  activate: (id: number | null) => void;
  add: (id: number, state: AttentionState) => void;
  /** Take these off, and return how to put them back exactly where they were. */
  remove: (ids: readonly number[], stateOf: StateOf) => () => void;
  swap: (a: number, b: number) => void;
  setLayout: (layout: AgentsLayout) => void;
  setLead: (id: number) => void;
  setZoomed: (id: number | null) => void;
  setOnPage: (ids: readonly number[]) => void;
  /** Sizes while an edge is dragged; `keepSizes` once it is let go. */
  setSizes: (sizes: { widths?: Record<number, number>; splits?: Record<number, number> }) => void;
  keepSizes: () => void;
  resetSizes: (which: "widths" | "splits") => void;
}

function readSaved(): SavedAgentsView {
  // Loaded by code that also runs without a browser, such as the status handlers.
  if (typeof window === "undefined") return NO_SAVED_VIEW;
  return (
    readLocalJson(STORAGE_KEY, savedSchema, () =>
      translateUi(
        "agents.view.storage.reset",
        "The saved layout of the Agents page could not be read. It starts over.",
      ),
    ) ?? NO_SAVED_VIEW
  );
}

function save(state: AgentsViewState): void {
  const { screen, added, removed, layout, leadId, widths, splits } = state;
  writeLocalJson(STORAGE_KEY, { screen, added, removed, layout, leadId, widths, splits }, () =>
    translateUi("agents.view.storage.failed", "Could not save the layout of the Agents page"),
  );
}

/** Who becomes active when `id` leaves: the pane that takes its place, else the last one. */
function activeAfter(
  state: Pick<AgentsViewState, "activeId" | "filtered" | "screen">,
  leaving: readonly number[],
): number | null {
  const { activeId } = state;
  if (activeId === null || !leaving.includes(activeId)) return activeId;
  const shown = state.filtered ?? state.screen;
  const index = shown.indexOf(activeId);
  const stays = (id: number): boolean => !leaving.includes(id);
  return shown.slice(index + 1).find(stays) ?? shown.slice(0, index).findLast(stays) ?? null;
}

function without(ids: readonly number[] | null, leaving: readonly number[]) {
  return ids?.filter((id) => !leaving.includes(id)) ?? null;
}

function isSameFilter(
  a: Pick<AgentsViewState, "scope" | "chips">,
  b: Pick<AgentsViewState, "scope" | "chips">,
): boolean {
  return a.scope === b.scope && a.chips === b.chips;
}

/** What taking `ids` off changes. */
function takenOff(
  state: AgentsViewState,
  ids: readonly number[],
  stateOf: StateOf,
): Partial<AgentsViewState> {
  const { screen, added, removed } = ids.reduce<ScreenMembers>(
    (current, id) => removeFromScreen(current, id, stateOf(id)),
    state,
  );
  const { filtered, dismissed, zoomedId } = state;
  return {
    screen,
    added,
    removed,
    filtered: without(filtered, ids),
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
  now: AgentsViewState,
  ids: readonly number[],
): Partial<AgentsViewState> {
  const isBack = ({ id }: RemovedMember): boolean => ids.includes(id);
  return {
    screen: putBackInPlace(now.screen, before.screen, ids),
    added: [...now.added, ...before.added.filter((id) => ids.includes(id))],
    // One already off the screen, taken off a narrowed view, stays off the screen.
    removed: [...now.removed.filter((one) => !isBack(one)), ...before.removed.filter(isBack)],
    filtered:
      before.filtered && now.filtered && isSameFilter(before, now)
        ? putBackInPlace(now.filtered, before.filtered, ids)
        : now.filtered,
    dismissed: now.dismissed.filter((one) => !isBack(one)),
  };
}

export const useAgentsViewStore = create<AgentsViewState>((set, get) => {
  /** Apply a change to what this device keeps, and keep it. */
  const setSaved = (patch: Partial<AgentsViewState>): void => {
    set(patch);
    save(get());
  };
  return {
    ...readSaved(),
    scope: "active",
    chips: [],
    filtered: null,
    dismissed: [],
    activeId: null,
    zoomedId: null,
    onPage: NOBODY,

    commitMembers: (members, { filtered, dismissed }) => {
      const state = get();
      if (filtered !== state.filtered || dismissed !== state.dismissed) {
        set({ filtered, dismissed });
      }
      const { screen, added, removed } = members;
      if (screen === state.screen && added === state.added && removed === state.removed) return;
      setSaved({ screen, added, removed });
    },
    setFilter: ({ scope = get().scope, chips = get().chips }) =>
      set({ scope, chips, filtered: null, dismissed: [], zoomedId: null }),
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
      set((state) => ({
        activeId: id,
        // The enlarged pane is the one the user works in: moving on moves it.
        zoomedId: state.zoomedId === null ? null : id,
      })),
    add: (id, state) => {
      const { filtered, dismissed } = get();
      setSaved({
        ...addToScreen(get(), id, state),
        filtered: filtered && !filtered.includes(id) ? [...filtered, id] : filtered,
        dismissed: dismissed.filter((other) => other.id !== id),
      });
    },
    remove: (ids, stateOf) => {
      const before = get();
      setSaved(takenOff(before, ids, stateOf));
      return () => setSaved(putBack(before, get(), ids));
    },
    swap: (a, b) => {
      const { screen, filtered, leadId } = get();
      setSaved({
        screen: swapPlaces(screen, a, b),
        filtered: filtered && swapPlaces(filtered, a, b),
        leadId: leadId === a ? b : leadId === b ? a : leadId,
      });
    },
    setLayout: (layout) => {
      const { activeId, leadId } = get();
      setSaved({ layout, zoomedId: null, leadId: layout === "lead" ? activeId : leadId });
    },
    setLead: (id) => setSaved({ leadId: id, activeId: id }),
    setZoomed: (id) =>
      set((state) => ({ zoomedId: id, activeId: id === null ? state.activeId : id })),
    setOnPage: (ids) => set({ onPage: ids.length === 0 ? NOBODY : ids }),
    setSizes: ({ widths, splits }) => {
      const state = get();
      set({
        widths: widths ? { ...state.widths, ...widths } : state.widths,
        splits: splits ? { ...state.splits, ...splits } : state.splits,
      });
    },
    keepSizes: () => save(get()),
    resetSizes: (which) => setSaved({ [which]: {} }),
  };
});

/** Whether the Agents page is open with this conversation as the pane in use. */
export function isPaneInUse(id: number): boolean {
  const { onPage, activeId } = useAgentsViewStore.getState();
  return activeId === id && onPage.includes(id);
}
