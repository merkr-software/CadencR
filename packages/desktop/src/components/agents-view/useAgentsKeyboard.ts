import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { useGlobalShortcutById } from "@/hooks/useShortcut";
import { AGENTS_LAYOUTS, type PaneDirection } from "@/lib/agents-view/pane-geometry";
import { getFocusedTabForFeature } from "@/lib/feature-focus-handoff";
import { getActiveFocusZone } from "@/lib/focus-zones";
import { isReplacementShown } from "@/lib/plugin-tabs/builtin-fallback";
import {
  hasOpenOverlay,
  isEditableShortcutTarget,
  isInCodeMirrorEditor,
} from "@/lib/shortcuts/dom-targets";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { currentGrid } from "@/stores/agents-view-types";
import type { AgentsActions } from "./useAgentsActions";
import { isDraggingAgent } from "./usePointerDrag";

interface UseAgentsKeyboardArgs {
  actions: AgentsActions;
  /** Null while composing: no pane is on screen. */
  activeId: number | null;
  zoomedId: number | null;
  isComposing: boolean;
  focusFinder: () => void;
  openAddMenu: () => void;
}

/**
 * The page's shortcuts, in the capture phase: they work from inside a terminal
 * or an editor, which would otherwise swallow the key.
 */
export function useAgentsKeyboard({
  actions,
  activeId,
  zoomedId,
  isComposing,
  focusFinder,
  openAddMenu,
}: UseAgentsKeyboardArgs): void {
  const onActive = (run: (id: number) => void) => (): void => {
    if (activeId !== null) run(activeId);
  };
  useDirections("agents-navigate", actions.moveFocus);
  useDirections("agents-move", actions.movePane);
  useAgentsShortcut("agents-pin", onActive(actions.togglePin));
  useAgentsShortcut("agents-hide", onActive(actions.remove));
  // In a file, the same keys list its symbols.
  useAgentsShortcut("agents-open-feature", onActive(actions.open), {
    applies: (event) => !isInCodeMirrorEditor(event.target),
  });
  useAgentsShortcut("agents-enlarge", onActive(actions.enlarge));
  useAgentsShortcut("agents-next-calling", actions.nextCalling);
  useAgentsShortcut("agents-tidy", actions.refresh, {
    applies: (event) => isForThePage(event, activeId),
  });
  useAgentsShortcut("agents-layout", nextLayout);
  useAgentsShortcut("agents-search", focusFinder);
  // While composing, the list of agents is already open.
  useAgentsShortcut("agents-add", isComposing ? focusFinder : openAddMenu);
  useAgentsShortcut("agents-compose", actions.toggleComposing);
  useAgentsShortcut("agents-new-grid", actions.newGrid);
  useAgentsShortcut("agents-grid-1-9", (event) => {
    const { grids } = useAgentsViewStore.getState();
    // Where Option types a symbol, only the physical key tells the digit.
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1];
    const grid = grids[Number(digit) - 1];
    if (grid) actions.showGrid(grid.id);
  });
  // A bare Escape belongs to the composer while it is typed in, and to whatever
  // is open above the pane.
  useGlobalShortcut(
    "Escape",
    (event) => {
      if (isEditableShortcutTarget(event.target) || hasOpenOverlay() || isDraggingAgent()) return;
      if (isComposing) actions.toggleComposing();
      else if (zoomedId !== null) actions.enlarge(zoomedId);
      consume(event);
    },
    { enabled: isComposing || zoomedId !== null },
  );
}

/**
 * ⌘R has other owners: a pane whose browser is in front reloads its web page, and
 * off macOS, Ctrl+R in a message searches the prompts already sent. With Shift,
 * from the palette or on a key of the user's own, it is always the page's.
 */
function isForThePage(event: KeyboardEvent, activeId: number | null): boolean {
  const isR = event.code === "KeyR" || event.key.toLowerCase() === "r";
  if (event.shiftKey || !isR) return true;
  // The page's panes keep a layout of their own, under the negative id (`AgentPane`).
  const layoutId = activeId === null ? null : -activeId;
  if (layoutId !== null && getFocusedTabForFeature(layoutId) === "browser") {
    // A custom tab in the browser's place has no page to reload.
    return isReplacementShown(layoutId, "browser");
  }
  return !event.ctrlKey || !isEditableShortcutTarget(event.target);
}

function nextLayout(): void {
  const state = useAgentsViewStore.getState();
  const index = AGENTS_LAYOUTS.indexOf(currentGrid(state).layout);
  state.setLayout(AGENTS_LAYOUTS[(index + 1) % AGENTS_LAYOUTS.length] ?? "grid");
}

function useDirections(
  prefix: "agents-navigate" | "agents-move",
  run: (direction: PaneDirection) => void,
): void {
  // In the sidebar, up and down move through its rows.
  const applies = (): boolean => getActiveFocusZone() !== "left-sidebar";
  useAgentsShortcut(`${prefix}-left`, () => run("left"), { repeats: true });
  useAgentsShortcut(`${prefix}-right`, () => run("right"), { repeats: true });
  useAgentsShortcut(`${prefix}-up`, () => run("up"), { applies, repeats: true });
  useAgentsShortcut(`${prefix}-down`, () => run("down"), { applies, repeats: true });
}

interface AgentsShortcutOptions {
  /** Whether the page takes the key, or leaves it to who else listens. */
  applies?: (event: KeyboardEvent) => boolean;
  /** Held down, it goes on. */
  repeats?: boolean;
}

function useAgentsShortcut(
  id: ShortcutId,
  run: (event: KeyboardEvent) => void,
  { applies, repeats = false }: AgentsShortcutOptions = {},
): void {
  useGlobalShortcutById(id, (event) => {
    if (applies && !applies(event)) return;
    consume(event);
    if (repeats || !event.repeat) run(event);
  });
}

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}
