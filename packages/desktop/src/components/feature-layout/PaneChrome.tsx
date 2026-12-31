import { useUiTranslation } from "@/lib/i18n/ui";
import {
  useRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { useDroppable } from "@dnd-kit/core";

import { Tabs, TabsList } from "@/components/ui/tabs";
import type { LayoutLeaf, TabKind } from "@/stores/feature-layout-schema";
import { useAutoLayoutStore } from "@/stores/auto-layout-store";
import { scrollStripWithWheel } from "@/lib/scroll-strip-with-wheel";
import { cn } from "@/lib/utils";
import { guideAnchor } from "@/lib/guides/guide-anchor";

import { AutoLayoutToggle } from "./AutoLayoutToggle";
import { LayoutMenu } from "./LayoutMenu";
import { PaneTabsMenu } from "./PaneTabsMenu";
import { DraggableTabTrigger, StaticTabTrigger, tabCloseAction } from "./PaneTabTriggers";
import {
  foldedFrameClass,
  foldedHeaderAttributes,
  PopPaneRail,
  PopPaneToggle,
  slidingFrameStyle,
  useReportFoldedSize,
} from "./pop-pane";
import type { FeatureTabs, PaneSlot } from "./types";
import { usePaneStripDrop } from "./use-pane-strip-drop";
import { useRevealActiveTab } from "./use-reveal-active-tab";
import { PhoneTabBar } from "./PhoneTabBar";

export interface PaneChromeProps {
  featureId: number;
  leaf: LayoutLeaf;
  tabs: FeatureTabs;
  isRoot: boolean;
  isFocused: boolean;
  splitsEnabled: boolean;
  /**
   * Root pane only: once it shares the page, draw it as a card like the panes
   * beside it instead of the page's ground (`useRootPaneCard`, off by default).
   */
  rootPaneCard?: boolean;
  /** Root pane only: extra controls trailing the strip, before AutoLayoutToggle. */
  stripActions?: ReactNode;
  /** Root pane only: a control that follows the last tab (the custom-tab "+"). */
  stripTabsEnd?: ReactNode;
  /** Root pane only: a title before the tabs, which then keep to their own width. */
  stripTitle?: ReactNode;
  /** Where the pane sits in its parent split; absent for a lone root pane. */
  slot?: PaneSlot;
  /**
   * Where the root pane's tabs sit: the strip on top, or the phone layout's
   * bottom tab bar (`PhoneTabBar`), which owns the bottom safe area.
   */
  tabPlacement?: TabPlacement;
  containerRef: RefObject<HTMLDivElement | null>;
  contentRef: (el: HTMLDivElement | null) => (() => void) | undefined;
  onFocusPane: () => void;
  onTabChange: (value: string) => void;
  onActivateTab: (tab: TabKind) => void;
  onDockTab: (tab: TabKind) => void;
  /** Take a closable (plugin) tab out of the layout. */
  onCloseTab: (tab: TabKind) => void;
  /** Make the pane a pop pane, or pin it open again. */
  onTogglePop: (pop: boolean) => void;
}

export type TabPlacement = "top" | "bottom";

export function PaneChrome(props: PaneChromeProps): ReactNode {
  const {
    featureId,
    leaf,
    tabs,
    isRoot,
    isFocused,
    splitsEnabled,
    rootPaneCard = false,
    slot,
    tabPlacement = "top",
    containerRef,
    contentRef,
    onFocusPane,
    onActivateTab,
    onCloseTab,
  } = props;
  const popCollapsed = slot?.popCollapsed ?? false;
  // Every pane but the root is a floating card. The root draws the page's
  // ground, unless the user wants it to be one of the cards in a split (see
  // feature-panes.css). `slot` is set for exactly the panes of a split.
  const floating = !isRoot || (rootPaneCard && slot !== undefined);
  const bottomBar = isRoot && tabPlacement === "bottom";
  const frameRef = useReportFoldedSize(slot);
  const autoRevealed = useAutoLayoutStore((s) =>
    s.revealed[featureId]?.paneId === leaf.id ? s.revealed[featureId].kind : undefined,
  );
  return (
    <div
      ref={frameRef}
      // The split's gutters key on these: a floating card stands as far from
      // the page's top edge as from its other edges (feature-panes.css).
      data-pane-frame={floating ? "floating" : "root"}
      {...foldedHeaderAttributes(slot)}
      data-grid-top={slot?.gridEdges.top || undefined}
      data-grid-right={slot?.gridEdges.right || undefined}
      data-grid-bottom={slot?.gridEdges.bottom || undefined}
      data-grid-left={slot?.gridEdges.left || undefined}
      className={cn(
        popCollapsed && slot ? foldedFrameClass(slot) : "h-full w-full",
        floating ? "p-1.5" : "pt-px",
      )}
      style={slidingFrameStyle(slot)}
    >
      <div
        ref={containerRef}
        data-pane-id={leaf.id}
        data-pane-root={isRoot || undefined}
        data-pane-focused={isFocused}
        data-pop-folded={popCollapsed || undefined}
        data-auto-revealed={autoRevealed}
        data-phone-tab-bar-host={bottomBar || undefined}
        onAnimationEnd={(event) => {
          if (event.target !== event.currentTarget || !autoRevealed) return;
          useAutoLayoutStore.getState().clearRevealed(featureId, leaf.id);
        }}
        className={cn(
          "relative flex h-full w-full flex-col bg-background outline-none",
          floating && "overflow-hidden rounded-lg border border-border shadow-md",
        )}
        {...paneFocusHandlers(popCollapsed, onFocusPane)}
      >
        {!bottomBar && <PaneTabsHeader {...props} />}
        <PaneBody
          paneId={leaf.id}
          hidden={popCollapsed}
          splitsEnabled={splitsEnabled}
          contentRef={contentRef}
        />
        {bottomBar && (
          <PhoneTabBar
            featureId={featureId}
            activeTabId={leaf.activeTabId}
            tabIds={leaf.tabIds}
            tabs={tabs}
            onActivateTab={onActivateTab}
            onCloseTab={onCloseTab}
          />
        )}
      </div>
    </div>
  );
}

/** The pane's tabs on top: the strip, or a folded pop pane's rail. */
function PaneTabsHeader({
  featureId,
  leaf,
  tabs,
  isRoot,
  isFocused,
  splitsEnabled,
  stripActions,
  stripTabsEnd,
  stripTitle,
  slot,
  onTabChange,
  onActivateTab,
  onDockTab,
  onCloseTab,
  onTogglePop,
}: PaneChromeProps): ReactNode {
  const rail = slot?.popCollapsed === true && slot.orientation === "horizontal";
  return rail && slot ? (
    <PopPaneRail
      paneId={leaf.id}
      leaf={leaf}
      tabs={tabs}
      slot={slot}
      splitsEnabled={splitsEnabled}
      onActivateTab={onActivateTab}
      onTogglePop={onTogglePop}
    />
  ) : (
    <PaneTabStrip paneId={leaf.id} enabled={splitsEnabled}>
      {stripTitle}
      <PaneTabs
        featureId={featureId}
        leaf={leaf}
        tabs={tabs}
        isRoot={isRoot}
        isFocused={isFocused}
        splitsEnabled={splitsEnabled}
        fitContent={stripTitle !== undefined}
        onTabChange={onTabChange}
        onActivateTab={onActivateTab}
        onDockTab={onDockTab}
        onCloseTab={onCloseTab}
      />
      {isRoot && stripTabsEnd && (
        <div data-pane-strip-tools className="flex shrink-0 items-center">
          {stripTabsEnd}
        </div>
      )}
      {stripTitle !== undefined && (
        <PaneTabsMenu leaf={leaf} tabs={tabs} onActivateTab={onActivateTab} />
      )}
      {isRoot && (splitsEnabled || stripActions) && (
        <div data-pane-strip-tools className="ml-auto flex shrink-0 items-center gap-0.5 pr-2">
          {stripActions}
          {splitsEnabled && <AutoLayoutToggle featureId={featureId} />}
          {splitsEnabled && <LayoutMenu featureId={featureId} />}
        </div>
      )}
      {!isRoot && splitsEnabled && slot && (
        <div data-pane-strip-tools className="ml-auto flex shrink-0 items-center pr-1">
          <PopPaneToggle slot={slot} pop={slot.pops} onToggle={onTogglePop} />
        </div>
      )}
    </PaneTabStrip>
  );
}

/**
 * The tab content host. A folded pop pane's body stays mounted (its host keeps
 * the tab content) but hidden, so the content sees no size and skips reflowing.
 */
function PaneBody({
  paneId,
  hidden,
  splitsEnabled,
  contentRef,
}: {
  paneId: string;
  hidden: boolean;
  splitsEnabled: boolean;
  contentRef: PaneChromeProps["contentRef"];
}): ReactNode {
  return (
    <div
      data-pane-body
      className={cn("relative min-h-0 flex-1 overflow-hidden", hidden && "hidden")}
    >
      <div ref={contentRef} className="h-full w-full" />
      {splitsEnabled && <PaneEdgeDropZones paneId={paneId} />}
    </div>
  );
}

/**
 * A press or focus inside the pane focuses it. A folded pop pane's header
 * opens on the click instead, once the click has reached its button: the
 * header moves (or turns from rail to strip) as the pane opens, and React
 * renders that between an event's capture and bubble passes. (A strip's tab
 * trigger still opens the pane on press, as it activates its tab then.)
 */
function paneFocusHandlers(
  popCollapsed: boolean,
  onFocusPane: () => void,
): Pick<HTMLAttributes<HTMLDivElement>, "onPointerDownCapture" | "onFocusCapture" | "onClick"> {
  if (popCollapsed) return { onClick: onFocusPane };
  return { onPointerDownCapture: onFocusPane, onFocusCapture: onFocusPane };
}

interface PaneTabsProps {
  featureId: number;
  leaf: LayoutLeaf;
  tabs: FeatureTabs;
  isRoot: boolean;
  isFocused: boolean;
  splitsEnabled: boolean;
  fitContent: boolean;
  onTabChange: (value: string) => void;
  onActivateTab: (tab: TabKind) => void;
  onDockTab: (tab: TabKind) => void;
  onCloseTab: (tab: TabKind) => void;
}

/** Set while the strip is used with a pointer; see feature-panes.css. */
function markPointerFocus(event: SyntheticEvent<HTMLElement>): void {
  event.currentTarget.dataset.pointerFocus = "";
}
/** A key moves along the tabs, or its release follows a Tab into the strip. */
function clearPointerFocus(event: SyntheticEvent<HTMLElement>): void {
  delete event.currentTarget.dataset.pointerFocus;
}

function PaneTabs({
  featureId,
  leaf,
  tabs,
  isRoot,
  isFocused,
  splitsEnabled,
  fitContent,
  onTabChange,
  onActivateTab,
  onDockTab,
  onCloseTab,
}: PaneTabsProps): ReactNode {
  const { t } = useUiTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  // Custom tab triggers appear once their definitions load, after the layout.
  const renderedTabCount = leaf.tabIds.filter((tab) => tabs[tab]).length;
  useRevealActiveTab(listRef, leaf.activeTabId, renderedTabCount);
  return (
    <Tabs
      value={leaf.activeTabId ?? ""}
      onValueChange={onTabChange}
      // Arrow keys move along the strip; Enter or Space opens the tab. Opening a
      // terminal or an editor hands it the keyboard, which would end the walk.
      activationMode="manual"
      className={cn("flex min-w-0", fitContent ? "shrink-0" : "flex-1")}
      onPointerDownCapture={markPointerFocus}
      onKeyDownCapture={clearPointerFocus}
      onKeyUpCapture={clearPointerFocus}
    >
      <TabsList
        ref={listRef}
        {...guideAnchor("layout.tabs")}
        className="flex-1 overflow-x-auto overflow-y-hidden border-b-0 [scrollbar-width:none]"
        onWheel={scrollStripWithWheel}
      >
        {leaf.tabIds.length === 0 && (
          <span className="px-3 py-2 text-xs italic text-muted-foreground">
            {t("workspace.tools.paneChrome.dragTabsHere", "Drag tabs here")}
          </span>
        )}
        {leaf.tabIds.map((tab) => {
          // The shell renders a view without unavailable tabs; stay defensive.
          const def = tabs[tab];
          if (!def) return null;
          // With splits off the only pane is the root: nothing to dock.
          const closeAction = tabCloseAction(def, isRoot || !splitsEnabled);
          const onClose = (): void => {
            if (closeAction === "close") onCloseTab(tab);
            else if (closeAction === "dock") onDockTab(tab);
          };
          return splitsEnabled ? (
            <DraggableTabTrigger
              key={tab}
              featureId={featureId}
              paneId={leaf.id}
              tab={tab}
              def={def}
              active={tab === leaf.activeTabId}
              closeAction={closeAction}
              isFocusedPane={isFocused}
              onActivate={() => onActivateTab(tab)}
              onClose={onClose}
            />
          ) : (
            <StaticTabTrigger
              key={tab}
              featureId={featureId}
              tab={tab}
              def={def}
              active={tab === leaf.activeTabId}
              closeAction={closeAction}
              isFocusedPane={isFocused}
              onActivate={() => onActivateTab(tab)}
              onClose={onClose}
            />
          );
        })}
      </TabsList>
    </Tabs>
  );
}

// ---------------------------------------------------------------------------
// Drop zones
// ---------------------------------------------------------------------------

/**
 * The pane's tab bar is itself the "merge into this pane" drop target. Drop a
 * dragged tab anywhere on the strip and it gets appended to this pane's tab
 * list — that's the natural gesture (matches how browsers move tabs between
 * windows).
 */
function PaneTabStrip({
  paneId,
  enabled,
  children,
}: {
  paneId: string;
  enabled: boolean;
  children: ReactNode;
}): ReactNode {
  const drop = usePaneStripDrop(paneId, enabled);
  return (
    <div
      ref={drop.setNodeRef}
      data-pane-tab-strip
      data-drop-over={drop.showOver || undefined}
      className={cn(
        "flex shrink-0 items-stretch border-b border-border transition-colors",
        drop.showOver && "bg-primary/15",
      )}
    >
      {children}
    </div>
  );
}

function PaneEdgeDropZones({ paneId }: { paneId: string }): ReactNode {
  return (
    <>
      <EdgeDropZone paneId={paneId} edge="top" />
      <EdgeDropZone paneId={paneId} edge="right" />
      <EdgeDropZone paneId={paneId} edge="bottom" />
      <EdgeDropZone paneId={paneId} edge="left" />
    </>
  );
}

const EDGE_THICKNESS = "30%";

function EdgeDropZone({
  paneId,
  edge,
}: {
  paneId: string;
  edge: "top" | "right" | "bottom" | "left";
}): ReactNode {
  const { setNodeRef, isOver, active } = useDroppable({
    id: `edge:${paneId}:${edge}`,
    data: { kind: "pane-edge", paneId, edge } as const,
  });
  if (!active) return null;
  // Thin strip along the matching edge, only active during a drag.
  const positional = {
    top: { top: 0, left: 0, right: 0, height: EDGE_THICKNESS },
    bottom: { bottom: 0, left: 0, right: 0, height: EDGE_THICKNESS },
    left: { top: 0, bottom: 0, left: 0, width: EDGE_THICKNESS },
    right: { top: 0, bottom: 0, right: 0, width: EDGE_THICKNESS },
  }[edge];
  return (
    <div
      ref={setNodeRef}
      aria-hidden
      style={positional}
      className={cn(
        "pointer-events-auto absolute z-20 transition-colors",
        isOver ? "bg-primary/40" : "bg-transparent",
      )}
    />
  );
}
