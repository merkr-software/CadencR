import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";
import { useElementSize, type ElementSize } from "@/hooks/useElementSize";
import {
  computeMap,
  computeStrip,
  type StripGeometry,
  type StripMap,
} from "@/lib/agents-view/pane-geometry";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { AgentsAddMenu } from "./AgentsAddMenu";
import { AgentsBar } from "./AgentsBar";
import { NoStrip } from "./AgentsEmptyStates";
import { AgentsFinder, type AgentsFinderHandle } from "./AgentsFinder";
import { AgentsMap, MAP_HEIGHT, MAP_MAX_WIDTH } from "./AgentsMap";
import { AgentsStrip } from "./AgentsStrip";
import { AgentsComposer } from "./composer/AgentsComposer";
import { useAgentsActions } from "./useAgentsActions";
import { useAgentsData } from "./useAgentsData";
import { useAgentsFilterSets } from "./useAgentsFilterSets";
import { useAgentsKeyboard } from "./useAgentsKeyboard";
import { useAgentsScreen, type AgentsScreen } from "./useAgentsScreen";
import { useFocusOnOpen } from "./useFocusOnOpen";
import { useGridColumns } from "./useGridColumns";
import { useAgentsCreatedHere, useNewAgent } from "./useNewAgent";
import { useStripScroll } from "./useStripScroll";

/**
 * The Agents page: conversations side by side, each one whole, in grids the user
 * composes. The first grid holds those that work or wait for the user. They come
 * by themselves and leave when the user tidies up; the page never moves one on
 * its own.
 */
export function AgentsView(): ReactElement {
  const areaRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLSpanElement>(null);
  const finderRef = useRef<AgentsFinderHandle>(null);
  const isComposing = useAgentsViewStore((state) => state.isComposing);
  const { isBrowsing, setIsBrowsing, isAdding, setIsAdding } = useHeaderMenus(isComposing);

  const { createdIds, addCreated } = useAgentsCreatedHere();
  const data = useAgentsData(createdIds);
  const chips = useAgentsViewStore((state) => state.chips);
  const filter = useAgentsFilterSets(chips, isBrowsing);
  const screen = useAgentsScreen(data, filter.sets);
  const { shown, activeId, zoomedId } = screen;
  // Not over an agent that waits for an answer.
  const isCalled = activeId !== null && screen.calling.includes(activeId);
  useGuideMoment("agents-grids", data.isReady && !isComposing && !isCalled);
  const isZoomed = zoomedId !== null;
  const columns = useGridColumns();
  const size = useElementSize(areaRef);
  const { geometry, map } = useLayout(
    screen,
    data.isReady && !isComposing ? size : null,
    columns.value,
  );
  const scroll = useStripScroll({
    scrollerRef,
    frameRef,
    geometry,
    map,
    gridId: screen.grid.id,
    calling: screen.calling,
    activeId,
    isZoomed,
  });
  useFocusOnOpen(scrollerRef, geometry !== null);
  const actions = useAgentsActions({ data, screen, geometry, reveal: scroll.reveal });
  const newAgent = useNewAgent(data, actions.goTo, addCreated);
  const focusFinder = useCallback(() => finderRef.current?.focus(), []);
  const openAddMenu = useCallback(() => setIsAdding(true), [setIsAdding]);
  useAgentsKeyboard({
    actions,
    activeId: isComposing ? null : activeId,
    zoomedId,
    isComposing,
    focusFinder,
    openAddMenu,
  });

  return (
    // One surface, flush with the sidebar, in every chassis: no `data-feature-chrome`,
    // whose page frame (theme-chrome.css) belongs under a header that joins the
    // sidebar's band. Each pane has a frame already.
    <div className="flex h-full flex-col bg-background">
      <AgentsBar screen={screen} columns={columns} actions={actions}>
        {geometry && map && (
          <AgentsMap
            {...{ geometry, map, frameRef, activeId, isZoomed }}
            features={data.features}
            goTo={actions.goTo}
          />
        )}
        <AgentsAddMenu
          {...{ data, shown }}
          open={isAdding}
          onOpenChange={setIsAdding}
          isCreating={newAgent.isCreating}
          onAdd={actions.goTo}
          onCreate={newAgent.create}
        />
        <AgentsFinder
          ref={finderRef}
          {...{ data, shown, filter }}
          onBrowse={setIsBrowsing}
          goTo={actions.goTo}
        />
      </AgentsBar>
      <div
        ref={areaRef}
        data-agents-area
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {isComposing && data.isReady ? (
          <AgentsComposer
            ref={finderRef}
            {...{ data, size, columns }}
            grid={screen.grid}
            onDone={actions.toggleComposing}
            onDelete={actions.deleteGrid}
          />
        ) : geometry ? (
          <AgentsStrip
            {...{ scrollerRef, geometry, data, activeId, zoomedId, scroll, actions }}
            newId={newAgent.newId}
          />
        ) : (
          <NoStrip
            {...{ data, screen, filter }}
            onAdd={openAddMenu}
            onCompose={actions.toggleComposing}
          />
        )}
      </div>
    </div>
  );
}

/**
 * What is open in the header: the find field's answers, the menu that adds. The
 * composer takes the place of both: neither is still open when it ends.
 */
function useHeaderMenus(isComposing: boolean) {
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  if (isComposing && (isBrowsing || isAdding)) {
    setIsBrowsing(false);
    setIsAdding(false);
  }
  return { isBrowsing, setIsBrowsing, isAdding, setIsAdding };
}

const MAP_SHARE = 0.17;

/** Where each pane sits, and the map of it; null while there is no pane to place or no room measured. */
function useLayout(
  { shown: ids, grid }: AgentsScreen,
  size: ElementSize | null,
  columns: number,
): { geometry: StripGeometry | null; map: StripMap | null } {
  const { layout, leadId, widths, splits } = grid;
  return useMemo(() => {
    if (!size || ids.length === 0) return { geometry: null, map: null };
    const geometry = computeStrip({ ids, ...size, layout, columns, leadId, widths, splits });
    // The header is as wide as the area: the map leaves the find field its room.
    const mapWidth = Math.min(MAP_MAX_WIDTH, size.width * MAP_SHARE);
    return { geometry, map: computeMap(geometry, MAP_HEIGHT, mapWidth) };
  }, [columns, ids, layout, leadId, size, splits, widths]);
}
