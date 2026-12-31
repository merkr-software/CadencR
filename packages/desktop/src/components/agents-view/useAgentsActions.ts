import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { useUpdateFeaturePinned } from "@/api/generated";
import { useLatestRef } from "@/hooks/useLatestRef";
import { ACTIVE_GRID_ID, isFollowedBy } from "@/lib/agents-view/agents-grid";
import {
  neighbourOf,
  type PaneDirection,
  type StripGeometry,
} from "@/lib/agents-view/pane-geometry";
import { apiErrorMessage } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { translateUi } from "@/lib/i18n/ui";
import { compareAttention, isStrongAttention } from "@/lib/sidebar-attention";
import { openingClearsForMe } from "@/stores/for-me-ack";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { currentGrid } from "@/stores/agents-view-types";
import { useUnreadStore } from "@/stores/unread-store";
import {
  toastDeleted,
  toastNobodyWaits,
  toastRefresh,
  toastRemoved,
  toastWithUndo,
} from "./agents-toasts";
import { gridTitle, openAgentGrid, sendToGrid } from "./grid-gestures";
import type { AgentsData } from "./useAgentsData";
import type { AgentsScreen } from "./useAgentsScreen";

/** Every gesture of the page; one stable object, so panes never re-render for it. */
export interface AgentsActions {
  /** The focus is in this pane: it is the active one. */
  activate: (id: number) => void;
  /**
   * The user clicks, types or scrolls there: a reply that ended meanwhile is
   * read. The focus alone doesn't tell: the window gives it back on its own.
   */
  markRead: (id: number) => void;
  /** Bring an agent into view and into focus, adding it to the grid if needed. */
  goTo: (id: number) => void;
  remove: (id: number) => void;
  /** Take off what is finished and read, or what no longer matches the filter. */
  tidy: () => void;
  /** Bring the page up to date: read the lists again, and tidy up. */
  refresh: () => void;
  /** Beside a large pane, take its place; else fill the screen, or stop filling it. */
  enlarge: (id: number) => void;
  swap: (id: number, overId: number) => void;
  /** Put it in another grid too. */
  sendTo: (id: number, gridId: number) => void;
  /** Start a grid with it, and go there. */
  openAlone: (id: number) => void;
  showGrid: (gridId: number) => void;
  /** Start a grid, and choose who is in it. */
  newGrid: () => void;
  /** Delete the grid shown, and go back to the one before it. */
  deleteGrid: () => void;
  /** Choose who is in the grid shown, or go back to its conversations. */
  toggleComposing: () => void;
  moveFocus: (direction: PaneDirection) => void;
  movePane: (direction: PaneDirection) => void;
  nextCalling: () => void;
  togglePin: (id: number) => void;
  open: (id: number) => void;
}

interface UseAgentsActionsArgs {
  data: AgentsData;
  screen: AgentsScreen;
  geometry: StripGeometry | null;
  reveal: (id: number, behavior?: ScrollBehavior) => void;
}

export function useAgentsActions({
  data,
  screen,
  geometry,
  reveal,
}: UseAgentsActionsArgs): AgentsActions {
  const latest = useLatestRef({ data, screen, geometry });
  const show = useShowPane(geometry, reveal);
  const togglePin = useTogglePin(latest);
  const navigate = useNavigate();

  return useMemo<AgentsActions>(() => {
    const store = useAgentsViewStore.getState;
    const goTo = (id: number): void => {
      store().stopComposing();
      const { filtered } = store();
      if (!(filtered ?? currentGrid(store()).screen).includes(id)) store().add(id);
      activate(id);
      markRead(id);
      show(id);
    };
    return {
      activate,
      markRead,
      goTo,
      remove: (id) => {
        leaveFocus([id]);
        const { agents, stateOf } = latest.current.data;
        const comesBack = isFollowedBy(currentGrid(store()), agents.get(id));
        toastRemoved(comesBack, store().remove([id], stateOf));
      },
      tidy: () => tidy(latest.current.screen, latest.current.data),
      refresh: () => refresh(latest.current.screen, latest.current.data),
      enlarge: (id) => {
        const { geometry: strip, screen: now } = latest.current;
        if (now.zoomedId !== null) store().setZoomed(null);
        else if (strip?.lead && strip.lead.id !== id) store().setLead(id);
        else store().setZoomed(id);
        show(id, "instant");
      },
      swap: (id, overId) => {
        store().swap(id, overId);
        store().activate(id);
        show(id);
      },
      sendTo: (id, gridId) => sendToGrid(gridId, id),
      openAlone: (id) => {
        const feature = latest.current.data.features.get(id);
        if (!feature) return;
        openAgentGrid(feature);
        goTo(id);
      },
      showGrid: (gridId) => followFocus(show, () => store().showGrid(gridId)),
      newGrid: () => {
        store().createGrid();
        store().startComposing();
      },
      deleteGrid: () =>
        followFocus(show, () => {
          const grid = currentGrid(store());
          toastDeleted(gridTitle(grid), store().deleteGrid(grid.id));
        }),
      toggleComposing: () => {
        if (store().isComposing) followFocus(show, () => store().stopComposing());
        else store().startComposing();
      },
      moveFocus: (direction) => {
        const { geometry: strip, screen: now } = latest.current;
        const next = strip && neighbourOf(strip, now.activeId, direction);
        if (next !== null) goTo(next);
      },
      movePane: (direction) => {
        const { geometry: strip, screen: now } = latest.current;
        const { activeId } = now;
        const other = strip && neighbourOf(strip, activeId, direction);
        if (activeId === null || other === null || now.zoomedId !== null) return;
        store().swap(activeId, other);
        show(activeId);
      },
      nextCalling: () => {
        const { screen: now, data: world } = latest.current;
        const next = nextCallingAgent(world, now.shown, now.activeId);
        if (next === null) return toastNobodyWaits();
        // It waits elsewhere: this grid stays as the user made it.
        if (!now.shown.includes(next)) store().showGrid(gridOf(next));
        goTo(next);
      },
      togglePin,
      open: (id) => {
        const { features, projects } = latest.current.data;
        const projectId = features.get(id)?.project_id;
        if (projectId === undefined) return;
        const cwd = projects.get(projectId)?.path;
        navigateToConversation(navigate, projectId, id, { cwd, featureKnown: true });
      },
    };
  }, [latest, navigate, show, togglePin]);
}

function activate(id: number): void {
  const { activeId, activate: setActive } = useAgentsViewStore.getState();
  if (activeId !== id) setActive(id);
}

function markRead(id: number): void {
  if (openingClearsForMe()) useUnreadStore.getState().markRead(id);
}

function tidy({ tidyable, isFiltered }: AgentsScreen, { stateOf }: AgentsData): void {
  if (tidyable.length === 0) return;
  const store = useAgentsViewStore.getState();
  leaveFocus(tidyable);
  const undo = isFiltered ? store.refilter() : store.remove(tidyable, stateOf);
  toastWithUndo(
    translateUi("agents.view.toast.tidied", "{{count}} agents tidied up", {
      count: tidyable.length,
      defaultValue_one: "{{count}} agent tidied up",
    }),
    undo,
  );
}

function refresh(screen: AgentsScreen, data: AgentsData): void {
  const reading = data.refresh();
  const failure = (error: unknown): string =>
    apiErrorMessage(error, translateUi("agents.view.error.title", "Could not load the agents"));
  const { isComposing } = useAgentsViewStore.getState();
  // While composing, nobody leaves the grid that the user didn't take off.
  if (isComposing || screen.tidyable.length === 0) return toastRefresh(reading, failure);
  tidy(screen, data);
  reading.catch((error: unknown) => toast.error(failure(error)));
}

/** A grid that has this agent: the one shown, behind its filter, else the first. */
function gridOf(id: number): number {
  const state = useAgentsViewStore.getState();
  const grids = [currentGrid(state), ...state.grids];
  return grids.find((grid) => grid.screen.includes(id))?.id ?? ACTIVE_GRID_ID;
}

/**
 * The agents that wait for an answer or failed: those on screen, then the
 * others, the most urgent first. The one after the active pane, around the loop.
 */
export function nextCallingAgent(
  { ids, stateOf }: Pick<AgentsData, "ids" | "stateOf">,
  shown: readonly number[],
  activeId: number | null,
): number | null {
  const isAway = (id: number): number => Number(!shown.includes(id));
  const calling = ids
    .filter((id) => isStrongAttention(stateOf(id)))
    .sort((a, b) => isAway(a) - isAway(b) || compareAttention(stateOf(a), stateOf(b)));
  if (calling.length === 0) return null;
  const index = activeId === null ? -1 : calling.indexOf(activeId);
  return calling[(index + 1) % calling.length] ?? null;
}

/**
 * Scroll a pane into view and focus it, once the layout has a place for it: an
 * agent just added, or a pane just moved, gets one in the next render.
 */
function useShowPane(
  geometry: StripGeometry | null,
  reveal: UseAgentsActionsArgs["reveal"],
): UseAgentsActionsArgs["reveal"] {
  const [wanted, setWanted] = useState<{ id: number; behavior?: ScrollBehavior } | null>(null);
  useEffect(() => {
    if (!wanted || !geometry?.panes.some((pane) => pane.id === wanted.id)) return;
    setWanted(null);
    reveal(wanted.id, wanted.behavior);
    focusPane(wanted.id);
  }, [geometry, reveal, wanted]);
  return useCallback((id, behavior) => setWanted({ id, behavior }), []);
}

/**
 * Change what the page shows. The focus, when it was in it or nowhere, goes to the
 * pane in use of what comes; on a tab or a button of the header, it stays there.
 */
function followFocus(show: (id: number) => void, change: () => void): void {
  const focused = document.activeElement ?? document.body;
  const wasElsewhere = focused !== document.body && !focused.closest("[data-agents-area]");
  change();
  const state = useAgentsViewStore.getState();
  const { screen } = currentGrid(state);
  // The pane in use may have been taken off since.
  const next = screen.find((id) => id === state.activeId) ?? screen[0];
  if (!wasElsewhere && next !== undefined && !state.isComposing) show(next);
}

/**
 * The focus of a pane about to leave goes to the strip, where the page's keys
 * go on working. Not to the next pane, which nobody asked to go to.
 */
function leaveFocus(leaving: readonly number[]): void {
  const pane = document.activeElement?.closest<HTMLElement>("[data-agent-pane]");
  if (!pane || !leaving.includes(Number(pane.dataset.agentPane))) return;
  pane.closest<HTMLElement>("[data-agents-strip]")?.focus({ preventScroll: true });
}

function focusPane(id: number): void {
  const pane = document.querySelector<HTMLElement>(`[data-agent-pane="${id}"]`);
  // Already working in it: the caret stays where it is.
  if (!pane || pane.contains(document.activeElement)) return;
  pane.focus({ preventScroll: true });
}

function useTogglePin(latest: { readonly current: { data: AgentsData } }): (id: number) => void {
  const queryClient = useQueryClient();
  const { mutate } = useUpdateFeaturePinned({
    mutation: {
      onSuccess: () => void invalidateFeatureLists(queryClient),
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi("agents.view.toast.pinFailed", "Could not change the pin"),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  return useCallback(
    (id: number) => {
      const feature = latest.current.data.features.get(id);
      if (feature) mutate({ id, data: { pinned: !feature.is_pinned } });
    },
    [latest, mutate],
  );
}
