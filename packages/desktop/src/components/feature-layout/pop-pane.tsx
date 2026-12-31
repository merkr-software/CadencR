import { useUiTranslation } from "@/lib/i18n/ui";
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import {
  PanelBottomCloseIcon,
  PanelBottomOpenIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PanelTopCloseIcon,
  PanelTopOpenIcon,
  type LucideIcon,
} from "lucide-react";

import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import { cn } from "@/lib/utils";
import type { LayoutLeaf, SplitOrientation, TabKind } from "@/stores/feature-layout-schema";
import type { SplitEdge } from "@/stores/feature-layout-tree";

import { FeatureTabIcon } from "./FeatureTabIcon";
import { TabTooltip } from "./PaneTabTriggers";
import type { FeatureTabs, PaneSlot } from "./types";
import { usePaneStripDrop } from "./use-pane-strip-drop";
import { axisLength } from "./use-pop-panel";

/**
 * Pop panes (`LayoutLeaf.pop`): a pane folded to its header along its split
 * edge until it takes focus, then expanded to its stored share, pushing its
 * sibling. It folds back as soon as another pane takes focus. On a top or
 * bottom edge the header is the pane's own tab strip; on a side, a rail.
 */

/** Edge of its split a pane sits on. */
export function paneEdge(orientation: SplitOrientation, index: 0 | 1): SplitEdge {
  if (orientation === "horizontal") return index === 0 ? "left" : "right";
  return index === 0 ? "top" : "bottom";
}

const OPPOSITE_EDGE: Record<SplitEdge, SplitEdge> = {
  left: "right",
  right: "left",
  top: "bottom",
  bottom: "top",
};

/**
 * While a pop pane slides in or out: its frame held at the open size and
 * pinned to the edge facing its sibling, so the moving panel uncovers it like
 * a drawer instead of squeezing it.
 */
export function slidingFrameStyle(slot: PaneSlot | undefined): CSSProperties | undefined {
  if (!slot || slot.slidingPx === null) return undefined;
  const facing = OPPOSITE_EDGE[paneEdge(slot.orientation, slot.index)];
  if (slot.orientation === "horizontal") {
    return { position: "absolute", top: 0, bottom: 0, [facing]: 0, width: slot.slidingPx };
  }
  return { position: "absolute", left: 0, right: 0, [facing]: 0, height: slot.slidingPx };
}

/**
 * Marks the frame of a folded pop pane, which is its header and no card. Beside
 * the root pane it continues the root's ground (theme-chrome.css).
 */
export function foldedHeaderAttributes(slot: PaneSlot | undefined): {
  "data-pop-header"?: "bar" | "rail";
  "data-root-ground"?: true;
  "data-pop-slid"?: true;
} {
  if (!slot?.popCollapsed) return {};
  return {
    "data-pop-header": slot.orientation === "vertical" ? "bar" : "rail",
    "data-root-ground": slot.besideRootGround || undefined,
    "data-pop-slid": slot.slid || undefined,
  };
}

/** The toggle's glyph: folds an open pane, opens a folded one for good. */
const EDGE_ICONS: Record<SplitEdge, { open: LucideIcon; folded: LucideIcon }> = {
  left: { open: PanelLeftCloseIcon, folded: PanelLeftOpenIcon },
  right: { open: PanelRightCloseIcon, folded: PanelRightOpenIcon },
  top: { open: PanelTopCloseIcon, folded: PanelTopOpenIcon },
  bottom: { open: PanelBottomCloseIcon, folded: PanelBottomOpenIcon },
};

/** Tooltip placement pointing into the content the header sits beside. */
const TOOLTIP_PLACEMENTS = {
  left: { toRight: true },
  right: { toLeft: true },
  top: {},
  bottom: { above: true },
} as const satisfies Record<SplitEdge, object>;

interface PopPaneRailProps {
  paneId: string;
  leaf: LayoutLeaf;
  tabs: FeatureTabs;
  slot: PaneSlot;
  splitsEnabled: boolean;
  onActivateTab: (tab: TabKind) => void;
  onTogglePop: (pop: boolean) => void;
}

/**
 * Header of a folded pop pane on a left or right edge: the pane's strip turned
 * on its side, one icon per tab. A tab opens the pane on it; the rail is also
 * the pane's drop target, as its strip would be.
 */
export function PopPaneRail({
  paneId,
  leaf,
  tabs,
  slot,
  splitsEnabled,
  onActivateTab,
  onTogglePop,
}: PopPaneRailProps): ReactNode {
  const { t } = useUiTranslation();
  const drop = usePaneStripDrop(paneId, splitsEnabled);
  const placement = TOOLTIP_PLACEMENTS[paneEdge(slot.orientation, slot.index)];
  return (
    <div
      ref={drop.setNodeRef}
      data-pop-pane-rail
      data-drop-over={drop.showOver || undefined}
      className={cn(
        "flex h-full flex-col items-center gap-0.5 p-1 transition-colors",
        drop.showOver && "bg-primary/15",
      )}
    >
      {leaf.tabIds.map((tab) => {
        const def = tabs[tab];
        if (!def) return null;
        return (
          <TabTooltip
            key={tab}
            def={def}
            label={t("workspace.tools.popPane.showTab", "Show {{name}}", { name: def.label })}
            placement={placement}
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("workspace.tools.popPane.showTab", "Show {{name}}", {
                name: def.label,
              })}
              data-feature-tab-kind={tab}
              onClick={() => onActivateTab(tab)}
              className={cn(
                "size-7 text-muted-foreground hover:text-foreground",
                tab === leaf.activeTabId && "text-foreground",
              )}
            >
              <FeatureTabIcon def={def} />
            </Button>
          </TabTooltip>
        );
      })}
      <div className="mt-auto">
        <PopPaneToggle slot={slot} pop onToggle={onTogglePop} />
      </div>
    </div>
  );
}

/** Folded frame: as small as its header along the split axis. */
export function foldedFrameClass(slot: PaneSlot): string {
  return slot.orientation === "horizontal" ? "h-full w-max" : "h-max w-full";
}

/**
 * Reports a folded pop pane's header size along its split axis, so the panel
 * folds to exactly the header the theme draws (tab height, paddings).
 */
export function useReportFoldedSize(slot: PaneSlot | undefined): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const report = slot?.popCollapsed ? slot.onFoldedSize : undefined;
  const horizontal = slot?.orientation === "horizontal";
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !report) return;
    const measure = (): void => report(axisLength(el, horizontal));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [horizontal, report]);
  return ref;
}

/** A folded pane shows that it pops: its toggle needs no pressed look on top. */
const FOLDED_TOGGLE_CLASS =
  "aria-pressed:bg-transparent aria-pressed:text-muted-foreground aria-pressed:hover:bg-foreground/[0.07] aria-pressed:hover:text-foreground";

interface PopPaneToggleProps {
  slot: PaneSlot;
  pop: boolean;
  onToggle: (pop: boolean) => void;
}

/** Strip button that turns a floating pane into a pop pane, or pins it open again. */
export function PopPaneToggle({ slot, pop, onToggle }: PopPaneToggleProps): ReactNode {
  const { t } = useUiTranslation();
  const Icon =
    EDGE_ICONS[paneEdge(slot.orientation, slot.index)][slot.popCollapsed ? "folded" : "open"];
  const label = pop
    ? t(
        "workspace.tools.popPane.popPaneShownOnlyWhileFocusedClick",
        "Pop pane: shown only while focused. Click to keep it open",
      )
    : t(
        "workspace.tools.popPane.popPaneFoldToItsHeaderUntil",
        "Pop pane: fold to its header until focused",
      );
  return (
    <ShortcutTooltip label={label} alignRight>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("workspace.tools.popPane.popPane", "Pop pane")}
        aria-pressed={pop}
        onClick={() => onToggle(!pop)}
        className={cn(TOOL_BUTTON_CLASS, slot.popCollapsed && FOLDED_TOGGLE_CLASS)}
      >
        <Icon className="size-3.5" />
      </Button>
    </ShortcutTooltip>
  );
}
