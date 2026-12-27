import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useUpdateFeaturePinned } from "@/api/generated";
import { useLatestRef } from "@/hooks/useLatestRef";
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
import { useUnreadStore } from "@/stores/unread-store";
import type { AgentsData } from "./useAgentsData";
import type { AgentsScreen } from "./useAgentsScreen";

const TOAST_ID = "agents-view-screen";

/** Every gesture of the page; one stable object, so panes never re-render for it. */
export interface AgentsActions {
  /** The focus is in this pane: it is the active one. */
  activate: (id: number) => void;
  /**
   * The user clicks, types or scrolls there: a reply that ended meanwhile is
   * read. The focus alone doesn't tell: the window gives it back on its own.
   */
  markRead: (id: number) => void;
  /** Bring an agent into view and into focus, adding it to the screen if needed. */
  goTo: (id: number) => void;
  remove: (id: number) => void;
  /** Take off what is finished and read, or what no longer matches the filter. */
  tidy: () => void;
  /** Beside a large pane, take its place; else fill the screen, or stop filling it. */
  enlarge: (id: number) => void;
  swap: (id: number, overId: number) => void;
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
      if (!latest.current.screen.shown.includes(id))
        store().add(id, latest.current.data.stateOf(id));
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
        const undo = store().remove([id], latest.current.data.stateOf);
        toastWithUndo(
          translateUi(
            "agents.view.toast.removed",
            "Taken off the screen. It comes back when it needs you.",
          ),
          undo,
        );
      },
      tidy: () => tidy(latest.current.screen, latest.current.data),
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
        const next = nextCallingAgent(latest.current.data, latest.current.screen.activeId);
        if (next !== null) goTo(next);
        else {
          toast.info(translateUi("agents.view.toast.nobodyWaits", "No agent is waiting for you."), {
            id: `${TOAST_ID}-nobody`,
          });
        }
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

function toastWithUndo(message: string, undo: () => void): void {
  toast(message, {
    id: TOAST_ID,
    action: { label: translateUi("agents.view.toast.undo", "Undo"), onClick: undo },
  });
}

/**
 * The agents that wait for an answer or failed, the most urgent first: the one
 * after the active pane, around the loop. On screen or not.
 */
export function nextCallingAgent(
  { ids, stateOf }: Pick<AgentsData, "ids" | "stateOf">,
  activeId: number | null,
): number | null {
  const calling = ids
    .filter((id) => isStrongAttention(stateOf(id)))
    .sort((a, b) => compareAttention(stateOf(a), stateOf(b)));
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
      onError: (error) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi("agents.view.toast.pinFailed", "Could not change the pin"),
          ),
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
