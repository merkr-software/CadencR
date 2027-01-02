import { useMemo, useRef, useState, type ReactNode } from "react";
import { DndContext, DragOverlay } from "@dnd-kit/core";

import { HomeBesideProvider } from "@/components/home/home-beside";
import {
  useWorkspaceActivity,
  type WorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { useFeatureLayoutHotkeys } from "@/hooks/useFeatureLayoutHotkeys";
import { useFeatureLayoutHydration } from "@/hooks/useFeatureLayoutHydration";
import { useFeatureLayoutPersistence } from "@/hooks/useFeatureLayoutPersistence";
import { useRootPaneCard } from "@/hooks/useRootPaneCard";
import { useAgentBrowserActivityListener } from "@/lib/auto-layout/agent-browser-activity";
import { useAutoLayoutTarget } from "@/lib/auto-layout/useAutoLayoutTarget";
import {
  getFocusedTab,
  isAgentAlone,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
  useLayoutFullscreenStore,
} from "@/stores/feature-layout-store";
import {
  ROOT_LEAF_ID,
  flatLayoutState,
  type FeatureLayoutState,
  type LayoutNode,
} from "@/stores/feature-layout-schema";
import { useReplacementShownTabs } from "@/lib/plugin-tabs/builtin-fallback";
import {
  findPaneContaining,
  getLeaves,
  getPluginTabs,
  getRowLeafIds,
  getEdgeLeafIds,
  restrictLayoutToTabs,
} from "@/stores/feature-layout-tree";

import { DragChip } from "./DragChip";
import { FullscreenToggle } from "./FullscreenToggle";
import { InterfaceOpening } from "./InterfaceOpening";
import type { OpeningLayout } from "./interface-opening";
import { LayoutShortcutBindings } from "./LayoutShortcutBindings";
import type { TabPlacement } from "./PaneChrome";
import { useStableTabIds } from "./feature-tabs";
import { SplitTreeRenderer } from "./SplitTreeRenderer";
import { TabContentRegistry } from "./TabContentRegistry";
import type { DragSource, FeatureTabActivationHandlers, FeatureTabs } from "./types";
import { showsNativeView } from "./use-pop-panel";
import { useFeatureDnd } from "./useFeatureDnd";

interface FeatureLayoutShellProps extends FeatureTabActivationHandlers {
  featureId: number;
  tabs: FeatureTabs;
  splitsEnabled?: boolean;
  hotkeysEnabled?: boolean;
  mountInactiveTabs?: boolean;
  /** Extra controls for the root pane's trailing strip area, before the auto layout toggle. */
  rootStripActions?: ReactNode;
  /** A control right after the root pane's tabs (the custom-tab "+" menu). */
  rootStripTabsEnd?: ReactNode;
  /** A title for the root pane's strip, before its tabs (an agents page pane). */
  rootStripTitle?: ReactNode;
  /** Where the root pane's tabs sit: the phone layout puts them in a bottom bar. */
  tabPlacement?: TabPlacement;
  /**
   * The agent alone, over a layout read ahead but neither applied nor written:
   * the conversation has no project yet. The other tabs say why they are closed
   * (`FeatureTabDef.disabledReason`); the saved layout applies once this is off.
   */
  agentOnly?: boolean;
}

/**
 * Top-level component consumed by ws-session. Owns:
 *   - DnD context (one per page) with sensors, collision detection, overlay.
 *   - Tab content registry (mounts every tab body once, portals it).
 *   - Layout hydration on mount (`useFeatureLayoutHydration`).
 *   - Keyboard shortcuts (Mod+Shift+A/H/T/G/E/B).
 *   - Auto layout registration (splits only) and the agent browser listener.
 *   - Fullscreen mode (splits only): the flat view of the focused tab, as
 *     with splits off, over a stored layout left untouched.
 *   - The saved layouts' user-bound shortcuts.
 *   - The split-tree renderer.
 *
 * Renders from a *view* of the stored layout limited to the tabs `tabs`
 * defines (`restrictLayoutToTabs`): a placed plugin tab whose plugin is
 * unavailable is hidden but keeps its place in the store, so re-enabling the
 * plugin brings it back where it was. Store mutations act on the raw layout.
 */
export function FeatureLayoutShell({
  featureId,
  tabs,
  onTerminalActivate,
  onEditorActivate,
  splitsEnabled: splitsAllowed = true,
  hotkeysEnabled: hotkeysAllowed = true,
  mountInactiveTabs = true,
  rootStripActions,
  rootStripTabsEnd,
  rootStripTitle,
  tabPlacement,
  agentOnly = false,
}: FeatureLayoutShellProps): ReactNode {
  const closed = useClosedInterface(featureId, { agentOnly, splitsAllowed });
  const splitsEnabled = splitsAllowed && !closed;
  const hotkeysEnabled = hotkeysAllowed && !closed;
  useFeatureLayoutHydration(featureId, { enabled: splitsAllowed, hold: agentOnly });
  useFeatureLayoutPersistence(featureId, { enabled: splitsEnabled });
  useFeatureLayoutHotkeys(featureId, {
    onTerminalActivate,
    onEditorActivate,
    enabled: hotkeysEnabled,
  });
  const shellRef = useRef<HTMLDivElement>(null);
  const { fullscreen, viewSplits } = useFullscreenView(splitsEnabled);
  useAutoLayoutTarget(featureId, shellRef, viewSplits);
  useAgentBrowserActivityListener();

  const visibleLayout = useVisibleLayout(featureId, tabs, { viewSplits, agentOnly: closed });
  const splitRoot = visibleLayout.splitRoot;
  // The agent alone on screen, its pop panes folded: it gets margins (see
  // `[data-agent-solo]` in feature-panes.css). Any open split keeps every pixel.
  const agentSolo = isAgentAlone(visibleLayout);
  // Home open next to the agent: the composer leaves it what both would say.
  const homeBeside = isTabVisible(visibleLayout, "home") && isTabVisible(visibleLayout, "agent");
  // The root pane sits in the page's top-left corner and paints it itself, so
  // the rail chassis need not clip the page to its rounded corner (see
  // rail-page-corner.css). Drawn as a card in a split, it is inset from the
  // corner instead, and the shell's own background paints the arc.
  const rootPaneInCorner = getEdgeLeafIds(splitRoot, "top")[0] === ROOT_LEAF_ID;
  const rootPaneCard = useRootPaneCard(viewSplits);
  // A floating card sits in the row of a root pane that is not one: the root's
  // tab strip lines up with the card's, under the card's top gutter
  // (feature-panes.css).
  const rootBesideCard = !rootPaneCard && getRowLeafIds(splitRoot, ROOT_LEAF_ID).length > 1;

  const opening = useOpening(featureId, splitRoot);

  const [activeSource, setActiveSource] = useState<DragSource | null>(null);
  const dnd = useFeatureDnd({
    featureId,
    onDragStart: setActiveSource,
    onDragEnd: () => setActiveSource(null),
  });

  return (
    <DndContext
      sensors={dnd.sensors}
      collisionDetection={dnd.collisionDetection}
      onDragStart={dnd.handleDragStart}
      onDragEnd={dnd.handleDragEnd}
      onDragCancel={dnd.handleDragCancel}
    >
      <HomeBesideProvider beside={homeBeside}>
        <TabContentRegistry
          featureId={featureId}
          tabs={tabs}
          layoutState={visibleLayout}
          mountVisibleOnly={!mountInactiveTabs}
        />
      </HomeBesideProvider>
      <div
        ref={shellRef}
        data-feature-layout-shell
        data-has-floating-pane={splitRoot.type === "split" ? "true" : undefined}
        data-agent-solo={agentSolo || undefined}
        data-layout-fullscreen={fullscreen || undefined}
        data-root-pane-corner={rootPaneInCorner || undefined}
        data-root-beside-card={rootBesideCard || undefined}
        className="relative h-full min-h-0 flex-1 overflow-hidden"
      >
        <SplitTreeRenderer
          featureId={featureId}
          node={splitRoot}
          path={[]}
          tabs={tabs}
          onTerminalActivate={onTerminalActivate}
          onEditorActivate={onEditorActivate}
          splitsEnabled={viewSplits}
          rootPaneCard={rootPaneCard}
          rootStripActions={
            splitsEnabled ? withFullscreenToggle(rootStripActions, fullscreen) : rootStripActions
          }
          rootStripTabsEnd={closed ? undefined : rootStripTabsEnd}
          rootStripTitle={rootStripTitle}
          tabPlacement={tabPlacement}
        />
        <InterfaceOpening
          shellRef={shellRef}
          featureId={featureId}
          closed={closed}
          splitRoot={splitRoot}
          {...opening}
        />
      </div>
      {splitsEnabled && hotkeysEnabled && <LayoutShortcutBindings featureId={featureId} />}
      <DragOverlay dropAnimation={null}>
        {activeSource ? <DragChip tab={activeSource.tab} tabs={tabs} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

/**
 * Fullscreen mode (splits only) shows the flat view of the focused tab, as with
 * splits off. Hydration and persistence keep running on the stored layout,
 * which the view never edits; auto layout stands down (`viewSplits`) so the
 * layout found on leaving is the one left.
 */
function useFullscreenView(splitsEnabled: boolean): { fullscreen: boolean; viewSplits: boolean } {
  const fullscreen = useLayoutFullscreenStore((s) => s.active) && splitsEnabled;
  return { fullscreen, viewSplits: splitsEnabled && !fullscreen };
}

/**
 * Whether the interface still waits for the first message. It then opens once,
 * on the user's own layout: not before that one is read.
 */
function useClosedInterface(
  featureId: number,
  { agentOnly, splitsAllowed }: { agentOnly: boolean; splitsAllowed: boolean },
): boolean {
  const isLayoutRead = useFeatureLayoutStore((s) => featureId in s.features);
  const [draftId, setDraftId] = useState<number | null>(null);
  const closed = agentOnly || (splitsAllowed && draftId === featureId && !isLayoutRead);
  // Forgotten once open: splits allowed later (a phone unfolded) close nothing again.
  const nextDraftId = closed ? featureId : null;
  if (draftId !== nextDraftId) setDraftId(nextDraftId);
  return closed;
}

/** What the opening needs to know of the layout it opens on, and of the page around it. */
function useOpening(
  featureId: number,
  splitRoot: LayoutNode,
): OpeningLayout & { activity: WorkspaceActivity } {
  const activity = useWorkspaceActivity();
  const replacedTabs = useReplacementShownTabs(featureId);
  return useMemo(
    () => ({
      activity,
      agentPaneId: findPaneContaining(splitRoot, "agent")?.id ?? ROOT_LEAF_ID,
      nativePaneIds: getLeaves(splitRoot)
        .filter((leaf) => showsNativeView(leaf, replacedTabs))
        .map((leaf) => leaf.id),
    }),
    [activity, replacedTabs, splitRoot],
  );
}

/** The layout on screen: the stored one, or a flat one, limited to the tabs `tabs` defines. */
function useVisibleLayout(
  featureId: number,
  tabs: FeatureTabs,
  { viewSplits, agentOnly }: { viewSplits: boolean; agentOnly: boolean },
): FeatureLayoutState {
  const layoutState = useFeatureLayoutStore(selectFeatureLayout(featureId));
  // Wherever splits are off (mobile, embedded cards) we substitute a flat
  // single-pane layout. That must be memoized: `selectFeatureLayout` returns a
  // referentially stable value (see its CAUTION note), but a fresh flat layout
  // per render would re-run `TabContentRegistry`'s pre-paint move effect and
  // re-arm its `setVisitedTabs` effect every render — which is what drove the
  // mobile "Maximum update depth exceeded" (#185) crash. See that component.
  const effectiveLayout = useMemo(
    () =>
      viewSplits
        ? layoutState
        : flatLayoutState(
            agentOnly ? "agent" : (getFocusedTab(layoutState) ?? "agent"),
            agentOnly ? [] : getPluginTabs(layoutState.splitRoot),
          ),
    [agentOnly, layoutState, viewSplits],
  );
  // Same #185 rule: the ids are identity-stable (callers rebuild `tabs` every
  // render), and the view is `effectiveLayout` itself when nothing is hidden.
  const availableTabIds = useStableTabIds(tabs);
  return useMemo(
    () => restrictLayoutToTabs(effectiveLayout, new Set(availableTabIds)),
    [availableTabIds, effectiveLayout],
  );
}

function withFullscreenToggle(actions: ReactNode, fullscreen: boolean): ReactNode {
  return (
    <>
      {actions}
      <FullscreenToggle active={fullscreen} />
    </>
  );
}
