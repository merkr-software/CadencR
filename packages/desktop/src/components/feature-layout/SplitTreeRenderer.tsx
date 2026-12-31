import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { GroupImperativeHandle, GroupProps } from "react-resizable-panels";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ROOT_LEAF_ID, type LayoutNode, type LayoutSplit } from "@/stores/feature-layout-schema";
import {
  useFeatureLayoutStore,
  useFocusedPaneId,
  type SplitPath,
} from "@/stores/feature-layout-store";
import {
  ALL_GRID_EDGES,
  childGridEdges,
  getEdgeLeafIds,
  storedSplitPath,
  type GridEdges,
} from "@/stores/feature-layout-tree";
import { noteUserLayoutChange } from "@/lib/auto-layout/auto-layout-controller";
import { useReplacementShownTabs } from "@/lib/plugin-tabs/builtin-fallback";

import { paneEdge } from "./pop-pane";
import { openableSizes, usePopPanel } from "./use-pop-panel";
import { TabPane } from "./TabPane";
import type { TabPlacement } from "./PaneChrome";
import type { FeatureTabActivationHandlers, FeatureTabs, PaneSlot } from "./types";

interface SplitTreeRendererProps extends FeatureTabActivationHandlers {
  featureId: number;
  node: LayoutNode;
  /** Path from the root split node to the current `node`, in terms of child indices (0 / 1). */
  path: SplitPath;
  tabs: FeatureTabs;
  splitsEnabled?: boolean;
  /** Draw the root pane of a split as a card (see `PaneChrome`). */
  rootPaneCard?: boolean;
  /** Trailing controls for the root pane's strip (see `FeatureLayoutShell`). */
  rootStripActions?: ReactNode;
  /** Control right after the root pane's tabs (see `FeatureLayoutShell`). */
  rootStripTabsEnd?: ReactNode;
  /** Leading title of the root pane's strip (see `FeatureLayoutShell`). */
  rootStripTitle?: ReactNode;
  /** Where the root pane's tabs sit (see `PaneChrome`). */
  tabPlacement?: TabPlacement;
  /** Where `node` sits in its parent split; absent for the tree's root node. */
  slot?: PaneSlot;
  /** The grid's outer edges `node` runs along (the tree's root node: all). */
  edges?: GridEdges;
}

/** Panel sizes are float percentages; anything finer than this is rounding. */
const SIZE_EPSILON = 0.1;

function isSameSize(reported: number, current: number): boolean {
  return Math.abs(reported - current) < SIZE_EPSILON;
}

/**
 * Recursively renders a `LayoutNode` tree. Splits map to `ResizablePanelGroup`,
 * leaves to `<TabPane>`. Resize events bubble up to the store so sizes
 * persist across reloads.
 */
export function SplitTreeRenderer(props: SplitTreeRendererProps): ReactNode {
  const { node } = props;
  if (node.type === "split") return <SplitRenderer {...props} node={node} />;
  return (
    <TabPane
      featureId={props.featureId}
      leaf={node}
      tabs={props.tabs}
      onTerminalActivate={props.onTerminalActivate}
      onEditorActivate={props.onEditorActivate}
      splitsEnabled={props.splitsEnabled ?? true}
      rootPaneCard={props.rootPaneCard}
      rootStripActions={props.rootStripActions}
      rootStripTabsEnd={props.rootStripTabsEnd}
      rootStripTitle={props.rootStripTitle}
      tabPlacement={props.tabPlacement}
      slot={props.slot}
    />
  );
}

/**
 * Moves the panels when other sizes are stored under a mounted split (a saved
 * layout applied, a pane moved to its other side): the group reads
 * `defaultLayout` only as it mounts. `usePopPanel` sizes a split with a pop pane.
 */
function useStoredLayout(
  [idA, idB]: readonly [string, string],
  [sizeA, sizeB]: readonly [number, number],
  pops: boolean,
): RefObject<GroupImperativeHandle | null> {
  const groupRef = useRef<GroupImperativeHandle>(null);
  useLayoutEffect(() => {
    if (!pops) groupRef.current?.setLayout({ [idA]: sizeA, [idB]: sizeB });
  }, [idA, idB, sizeA, sizeB, pops]);
  return groupRef;
}

function SplitRenderer({
  featureId,
  node,
  path,
  edges = ALL_GRID_EDGES,
  ...childProps
}: SplitTreeRendererProps & { node: LayoutSplit }): ReactNode {
  const setSplitSizes = useFeatureLayoutStore((s) => s.setSplitSizes);
  const focusedPaneId = useFocusedPaneId(featureId);
  const pop = usePopPanel(node, focusedPaneId, useReplacementShownTabs(featureId));

  const pathKey = path.join("-");
  const ids = [`panel-${pathKey}-0`, `panel-${pathKey}-1`] as const;
  const [defaultA, defaultB] = node.sizes ?? [50, 50];
  const groupRef = useStoredLayout(ids, [defaultA, defaultB], pop.index !== null);

  // `onLayoutChanged` fires after the user releases (or keyboard-nudges) a
  // resize handle, and we persist the result so it survives reloads. It also
  // fires when the group lays its panels out again on its own: on mount, or as
  // a pop pane opens and its panel takes a minimum size back, still at its
  // header's. Those reports must neither hold off agent reveals nor teach the
  // split a size the user never picked. A folded pop pane's header is not a size
  // either: the split keeps the share the pane pops back to.
  const onLayoutChanged: GroupProps["onLayoutChanged"] = (layout, { isUserInteraction }) => {
    if (!isUserInteraction) return;
    const sizeA = layout[ids[0]];
    const sizeB = layout[ids[1]];
    if (typeof sizeA !== "number" || typeof sizeB !== "number") return;
    if (pop.folded) return;
    if (isSameSize(sizeA, defaultA) && isSameSize(sizeB, defaultB)) return;
    noteUserLayoutChange(featureId);
    // `node` may come from a view that hid an unavailable plugin pane; size
    // the split it stands for in the stored layout.
    const sizes = openableSizes([sizeA, sizeB], pop.index);
    setSplitSizes(featureId, storedSplitPath(node, path), sizes);
  };

  const renderChild = (index: 0 | 1): ReactNode => {
    const popping = pop.index === index;
    const childEdges = childGridEdges(edges, node.orientation, index);
    const sibling = node.children[index === 0 ? 1 : 0];
    return (
      <ResizablePanel
        id={ids[index]}
        // What a double-click on the handle goes back to. The split's own sizes
        // are the group's `defaultLayout`.
        defaultSize="50%"
        minSize={popping ? pop.minSize : 10}
        panelRef={pop.panelRefs[index]}
        elementRef={pop.elementRefs[index]}
        onResize={popping ? pop.onResize : undefined}
        // A sliding pop pane is laid out at its open size inside the moving
        // panel: anchor it here and clip what is not uncovered yet.
        className={popping ? "relative" : undefined}
        style={popping ? { overflow: "hidden" } : undefined}
      >
        <SplitTreeRenderer
          {...childProps}
          featureId={featureId}
          node={node.children[index]}
          path={[...path, index]}
          edges={childEdges}
          slot={{
            orientation: node.orientation,
            index,
            pops: popping,
            popCollapsed: popping && pop.collapsed,
            besideRootGround:
              popping &&
              !childProps.rootPaneCard &&
              // The sibling touches the pane along the edge of the same name.
              getEdgeLeafIds(sibling, paneEdge(node.orientation, index)).includes(ROOT_LEAF_ID),
            slidingPx: popping ? pop.slidingPx : null,
            slid: popping && pop.slid,
            onFoldedSize: pop.onFoldedSize,
            gridEdges: childEdges,
          }}
        />
      </ResizablePanel>
    );
  };

  return (
    <ResizablePanelGroup
      groupRef={groupRef}
      orientation={node.orientation}
      defaultLayout={{ [ids[0]]: defaultA, [ids[1]]: defaultB }}
      onLayoutChanged={onLayoutChanged}
      data-pop-motion={pop.slidingPx !== null || undefined}
      className="h-full"
    >
      {renderChild(0)}
      {/* Transparent handle: the floating-block padding around each pane
          provides the visual gap, so the handle just needs to stay grabbable
          (its ::after pseudo gives a generous hit zone) without painting a
          gray divider line. A folded pop pane opens by click, not by drag:
          its disabled handle shows nothing and takes no pointer. */}
      <ResizableHandle className="bg-transparent" disabled={pop.folded} />
      {renderChild(1)}
    </ResizablePanelGroup>
  );
}
