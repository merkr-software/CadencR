import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { useGlobalShortcutById } from "@/hooks/useShortcut";
import { AGENTS_LAYOUTS, type PaneDirection } from "@/lib/agents-view/pane-geometry";
import { getActiveFocusZone } from "@/lib/focus-zones";
import {
  hasOpenOverlay,
  isEditableShortcutTarget,
  isInCodeMirrorEditor,
} from "@/lib/shortcuts/dom-targets";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import type { AgentsActions } from "./useAgentsActions";

interface UseAgentsKeyboardArgs {
  actions: AgentsActions;
  activeId: number | null;
  zoomedId: number | null;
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
  useAgentsShortcut(
    "agents-open-feature",
    onActive(actions.open),
    (event) => !isInCodeMirrorEditor(event.target),
  );
  useAgentsShortcut("agents-enlarge", onActive(actions.enlarge));
  useAgentsShortcut("agents-next-calling", actions.nextCalling);
  useAgentsShortcut("agents-tidy", actions.tidy);
  useAgentsShortcut("agents-layout", nextLayout);
  useAgentsShortcut("agents-search", focusFinder);
  useAgentsShortcut("agents-add", openAddMenu);
  // A bare Escape belongs to the composer while it is typed in, and to whatever
  // is open above the pane.
  useGlobalShortcut(
    "Escape",
    (event) => {
      if (zoomedId === null || isEditableShortcutTarget(event.target) || hasOpenOverlay()) return;
      consume(event);
      actions.enlarge(zoomedId);
    },
    { enabled: zoomedId !== null },
  );
}

function nextLayout(): void {
  const { layout, setLayout } = useAgentsViewStore.getState();
  const index = AGENTS_LAYOUTS.indexOf(layout);
  setLayout(AGENTS_LAYOUTS[(index + 1) % AGENTS_LAYOUTS.length] ?? "grid");
}

function useDirections(
  prefix: "agents-navigate" | "agents-move",
  run: (direction: PaneDirection) => void,
): void {
  // In the sidebar, up and down move through its rows.
  const outsideSidebar = (): boolean => getActiveFocusZone() !== "left-sidebar";
  useAgentsShortcut(`${prefix}-left`, () => run("left"));
  useAgentsShortcut(`${prefix}-right`, () => run("right"));
  useAgentsShortcut(`${prefix}-up`, () => run("up"), outsideSidebar);
  useAgentsShortcut(`${prefix}-down`, () => run("down"), outsideSidebar);
}

function useAgentsShortcut(
  id: ShortcutId,
  run: () => void,
  applies: (event: KeyboardEvent) => boolean = () => true,
): void {
  useGlobalShortcutById(id, (event) => {
    if (!applies(event)) return;
    consume(event);
    run();
  });
}

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}
