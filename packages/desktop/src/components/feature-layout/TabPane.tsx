import { requestTabChange } from "../editor/editor-leave";
import { useCallback, useMemo, useRef, type ReactNode } from "react";
import { ROOT_LEAF_ID, type LayoutLeaf, type TabKind } from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore, useFocusedPaneId } from "@/stores/feature-layout-store";
import { makeTabHostKey, useTabHostRegistry } from "@/stores/tab-host-registry";
import { useFreezeWidthDuringResize } from "@/lib/use-freeze-width-during-resize";
import { noteUserLayoutChange } from "@/lib/auto-layout/auto-layout-controller";
import { PaneChrome, type PaneChromeProps, type TabPlacement } from "./PaneChrome";
import type { FeatureTabActivationHandlers, FeatureTabs, PaneSlot } from "./types";
import { trackFeature, trackPane } from "@/lib/feature-usage";

interface TabPaneProps extends FeatureTabActivationHandlers {
  featureId: number;
  leaf: LayoutLeaf;
  tabs: FeatureTabs;
  splitsEnabled?: boolean;
  /** Draw the root pane of a split as a card (see `PaneChrome`). */
  rootPaneCard?: boolean;
  rootStripActions?: ReactNode;
  /** Control right after the root pane's tabs (see `FeatureLayoutShell`). */
  rootStripTabsEnd?: ReactNode;
  rootStripTitle?: ReactNode;
  /** Where the pane sits in its parent split; absent for a lone root pane. */
  slot?: PaneSlot;
  tabPlacement?: TabPlacement;
}

/**
 * One pane in the split grid. Owns:
 *   - A line-style tab strip (shadcn Tabs).
 *   - A content host `<div>` registered into `tab-host-registry` so portals
 *     can target it.
 *   - 5 drop zones (4 edges + 1 center) overlaid on the content area when a
 *     drag is active. Each zone is a `useDroppable` with edge metadata.
 *   - For the root pane, `rootStripActions` + the LayoutMenu trailing the strip.
 */
export function TabPane({
  featureId,
  leaf,
  tabs,
  onTerminalActivate,
  onEditorActivate,
  splitsEnabled = true,
  rootPaneCard,
  rootStripActions,
  rootStripTabsEnd,
  rootStripTitle,
  slot,
  tabPlacement,
}: TabPaneProps): ReactNode {
  const setFocusedPane = useFeatureLayoutStore((s) => s.setFocusedPane);
  const focusedPaneId = useFocusedPaneId(featureId);

  const containerRef = useRef<HTMLDivElement>(null);
  // With splits off this pane is a flat view of the stored layout, which may
  // still hold panes (hydrated from the desktop's saved layout): its root id
  // names a pane that does not hold every tab, so focusing it would swap the
  // tab on screen for the stored root's. Activation moves focus instead.
  const markPaneFocused = useCallback((): void => {
    if (splitsEnabled) setFocusedPane(featureId, leaf.id);
  }, [featureId, leaf.id, setFocusedPane, splitsEnabled]);

  const setContentRef = usePaneContentRef(featureId, leaf, markPaneFocused);

  const isRoot = leaf.id === ROOT_LEAF_ID;
  // A flat view is its feature's one pane on screen, whichever stored pane holds focus.
  const isFocused = !splitsEnabled || focusedPaneId === leaf.id;
  const activatedTabRef = useRef<TabKind | null>(null);

  const notifyTabActivation = useCallback(
    (tab: TabKind): void => {
      if (tab === "terminal") onTerminalActivate?.();
      if (tab === "editor") onEditorActivate?.();
    },
    [onEditorActivate, onTerminalActivate],
  );

  const activateTab = useCallback(
    (tab: TabKind): void => {
      if (tabs[tab]?.disabledReason || activatedTabRef.current === tab) return;
      activatedTabRef.current = tab;
      queueMicrotask(() => {
        if (activatedTabRef.current === tab) activatedTabRef.current = null;
      });
      requestTabChange(
        featureId,
        tab,
        () => {
          trackPane(featureId, tab);
          markPaneFocused();
          // Re-clicking the tab already showing isn't arranging anything, so it
          // must not hold off the agent's next reveal.
          if (leaf.activeTabId !== tab) {
            noteUserLayoutChange(featureId);
            showTab(featureId, leaf.id, tab, splitsEnabled);
          }
          notifyTabActivation(tab);
        },
        !splitsEnabled,
      );
    },
    [
      featureId,
      leaf.activeTabId,
      leaf.id,
      markPaneFocused,
      notifyTabActivation,
      splitsEnabled,
      tabs,
    ],
  );

  const handleTabChange = useCallback(
    (value: string): void => {
      activateTab(value as TabKind);
    },
    [activateTab],
  );

  const layoutActions = useMemo(() => paneLayoutActions(featureId, leaf.id), [featureId, leaf.id]);

  return (
    <PaneChrome
      featureId={featureId}
      leaf={leaf}
      tabs={tabs}
      isRoot={isRoot}
      isFocused={isFocused}
      splitsEnabled={splitsEnabled}
      rootPaneCard={rootPaneCard}
      stripActions={isRoot ? rootStripActions : undefined}
      stripTabsEnd={isRoot ? rootStripTabsEnd : undefined}
      stripTitle={isRoot ? rootStripTitle : undefined}
      slot={slot}
      tabPlacement={tabPlacement}
      containerRef={containerRef}
      contentRef={setContentRef}
      onFocusPane={markPaneFocused}
      onTabChange={handleTabChange}
      onActivateTab={activateTab}
      {...layoutActions}
    />
  );
}

/**
 * The pane's content element: registered as the host its tabs portal into, and
 * focusing the pane (and counting the tab it shows) when the user works in it.
 */
function usePaneContentRef(
  featureId: number,
  leaf: LayoutLeaf,
  markPaneFocused: () => void,
): (el: HTMLDivElement | null) => (() => void) | undefined {
  const registerHost = useTabHostRegistry((s) => s.registerHost);
  const unregisterHost = useTabHostRegistry((s) => s.unregisterHost);
  const hostKey = makeTabHostKey(featureId, leaf.id);
  const shownTabRef = useRef(leaf.activeTabId);
  shownTabRef.current = leaf.activeTabId;

  // Tab-resize perf: lock the pane's content host width for the duration of
  // any panel-resize drag. This single freeze covers every tab (terminal,
  // editor, agent, diff) because their roots fill the host, so they inherit
  // the locked width and skip per-pointer-move reflow. Without this, dragging
  // the global sidebar would still feel sluggish whenever the pane held heavy
  // content (xterm, dozens of CodeMirror instances in a diff, etc.) — the
  // AgentStream-only freeze covered just one tab kind.
  const freezeWidthRef = useFreezeWidthDuringResize<HTMLDivElement>();

  return useCallback(
    (el: HTMLDivElement | null): (() => void) | undefined => {
      freezeWidthRef.current = el;
      if (!el) return undefined;
      registerHost(hostKey, el);
      // A split keeps tabs in view that are then never picked in a strip.
      const onPointerDown = (): void => {
        trackPane(featureId, shownTabRef.current);
        markPaneFocused();
      };
      el.addEventListener("pointerdown", onPointerDown, { capture: true });
      el.addEventListener("focusin", markPaneFocused, { capture: true });
      return () => {
        freezeWidthRef.current = null;
        el.removeEventListener("pointerdown", onPointerDown, { capture: true });
        el.removeEventListener("focusin", markPaneFocused, { capture: true });
        unregisterHost(hostKey, el);
      };
    },
    // `freezeWidthRef` is a stable ref object — intentionally omitted from deps.
    [featureId, hostKey, markPaneFocused, registerHost, unregisterHost],
  );
}

/**
 * Makes `tab` the pane's active tab. A flat view (splits off) instead activates
 * it in the stored pane that holds it and focuses that pane, since the view
 * shows the focused pane's tab. (`addTab` would also place a tab the stored
 * layout lacks; parsing restores every built-in, so that is only a fallback.)
 */
function showTab(featureId: number, paneId: string, tab: TabKind, splitsEnabled: boolean): void {
  const store = useFeatureLayoutStore.getState();
  if (splitsEnabled) store.setPaneActiveTab(featureId, paneId, tab);
  else store.addTab(featureId, tab);
}

/**
 * The strip's structural edits: each holds off auto layout's next reveal, as
 * the user just arranged the panes themselves.
 */
function paneLayoutActions(
  featureId: number,
  paneId: string,
): Pick<PaneChromeProps, "onDockTab" | "onCloseTab" | "onTogglePop"> {
  const store = useFeatureLayoutStore.getState;
  const structural = (): void => noteUserLayoutChange(featureId, { structural: true });
  return {
    onDockTab: (tab) => {
      structural();
      store().dockTab(featureId, tab);
    },
    onCloseTab: (tab) => {
      structural();
      store().removeTab(featureId, tab);
    },
    onTogglePop: (pop) => {
      trackFeature("pane_pop");
      structural();
      store().setPanePop(featureId, paneId, pop);
    },
  };
}
