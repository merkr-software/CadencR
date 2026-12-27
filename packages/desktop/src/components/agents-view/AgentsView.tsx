import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { useUnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import { useElementSize, type ElementSize } from "@/hooks/useElementSize";
import {
  computeMap,
  computeStrip,
  type StripGeometry,
  type StripMap,
} from "@/lib/agents-view/pane-geometry";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { AgentsAddMenu } from "./AgentsAddMenu";
import { AgentsBar } from "./AgentsBar";
import { AgentsLoadError, AgentsLoading, AgentsNobody, AgentsNoMatch } from "./AgentsEmptyStates";
import { AgentsFinder, type AgentsFinderHandle } from "./AgentsFinder";
import { AgentsMap, MAP_HEIGHT, MAP_MAX_WIDTH } from "./AgentsMap";
import { AgentsStrip } from "./AgentsStrip";
import { useAgentsActions } from "./useAgentsActions";
import { useAgentsData, type AgentsData } from "./useAgentsData";
import { useAgentsFilterSets, type AgentsFilterSets } from "./useAgentsFilterSets";
import { useAgentsKeyboard } from "./useAgentsKeyboard";
import { useAgentsScreen, type AgentsScreen } from "./useAgentsScreen";
import { useFocusOnOpen } from "./useFocusOnOpen";
import { useNewAgent } from "./useNewAgent";
import { useStripScroll } from "./useStripScroll";

/**
 * The Agents page: the conversations that work or wait for the user, side by
 * side, each one whole. They come by themselves and leave when the user tidies
 * up; the page never moves one on its own.
 */
export function AgentsView(): ReactElement {
  const areaRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLSpanElement>(null);
  const finderRef = useRef<AgentsFinderHandle>(null);
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [isAdding, setIsAdding] = useState(false);

  const data = useAgentsData();
  const chips = useAgentsViewStore((state) => state.chips);
  const filter = useAgentsFilterSets(chips, isBrowsing);
  const screen = useAgentsScreen(data, filter.sets);
  const { shown, activeId, zoomedId } = screen;
  const perRow = useUnifiedAgentsPerRowSetting();
  const size = useElementSize(areaRef);
  const { geometry, map } = useLayout(shown, size, perRow.value, data.isReady);
  const scroll = useStripScroll({
    scrollerRef,
    frameRef,
    geometry,
    map,
    calling: screen.calling,
    activeId,
    isZoomed: zoomedId !== null,
  });
  useFocusOnOpen(scrollerRef, geometry !== null);
  const actions = useAgentsActions({ data, screen, geometry, reveal: scroll.reveal });
  const newAgent = useNewAgent(data, actions.goTo);
  const focusFinder = useCallback(() => finderRef.current?.focus(), []);
  const openAddMenu = useCallback(() => setIsAdding(true), []);
  useAgentsKeyboard({ actions, activeId, zoomedId, focusFinder, openAddMenu });

  return (
    // Same chassis hooks as the conversation page: CadencR themes lift the
    // panes into a raised page card under a header that joins the sidebar band.
    <div data-feature-chrome="standard" className="flex h-full flex-col bg-background">
      <AgentsBar
        screen={screen}
        map={
          geometry &&
          map && (
            <AgentsMap
              geometry={geometry}
              map={map}
              frameRef={frameRef}
              features={data.features}
              activeId={activeId}
              isZoomed={zoomedId !== null}
              goTo={actions.goTo}
            />
          )
        }
        addMenu={
          <AgentsAddMenu
            data={data}
            shown={shown}
            open={isAdding}
            onOpenChange={setIsAdding}
            isCreating={newAgent.isCreating}
            onAdd={actions.goTo}
            onCreate={newAgent.create}
          />
        }
        finder={
          <AgentsFinder
            ref={finderRef}
            data={data}
            shown={shown}
            filter={filter}
            onBrowse={setIsBrowsing}
            goTo={actions.goTo}
          />
        }
        perRow={perRow}
        onTidy={actions.tidy}
      />
      <div
        ref={areaRef}
        data-feature-layout-shell
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {geometry ? (
          <AgentsStrip
            scrollerRef={scrollerRef}
            geometry={geometry}
            data={data}
            activeId={activeId}
            zoomedId={zoomedId}
            newId={newAgent.newId}
            scroll={scroll}
            actions={actions}
          />
        ) : (
          <NoStrip data={data} screen={screen} filter={filter} onAdd={openAddMenu} />
        )}
      </div>
    </div>
  );
}

const MAP_SHARE = 0.17;

/** Where each pane sits, and the map of it; null while there is no pane to place or no room measured. */
function useLayout(
  ids: readonly number[],
  size: ElementSize | null,
  columns: number,
  isReady: boolean,
): { geometry: StripGeometry | null; map: StripMap | null } {
  const layout = useAgentsViewStore((state) => state.layout);
  const leadId = useAgentsViewStore((state) => state.leadId);
  const widths = useAgentsViewStore((state) => state.widths);
  const splits = useAgentsViewStore((state) => state.splits);
  return useMemo(() => {
    if (!size || !isReady || ids.length === 0) return { geometry: null, map: null };
    const geometry = computeStrip({ ids, ...size, layout, columns, leadId, widths, splits });
    // The header is as wide as the area: the map leaves the find field its room.
    const mapWidth = Math.min(MAP_MAX_WIDTH, size.width * MAP_SHARE);
    return { geometry, map: computeMap(geometry, MAP_HEIGHT, mapWidth) };
  }, [columns, ids, isReady, layout, leadId, size, splits, widths]);
}

/** What the area says when no pane can be laid out. */
function NoStrip({
  data,
  screen,
  filter,
  onAdd,
}: {
  data: AgentsData;
  screen: AgentsScreen;
  filter: AgentsFilterSets;
  onAdd: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const scope = useAgentsViewStore((state) => state.scope);
  const hasChips = useAgentsViewStore((state) => state.chips.length > 0);
  const { error, retry } = data.error ? data : filter;
  // With panes to show, only the measure of the area is missing.
  if (error && screen.shown.length === 0) {
    return (
      <AgentsLoadError
        message={apiErrorMessage(error, t("agents.view.error.unknown", "Unknown error"))}
        onRetry={retry}
      />
    );
  }
  if (!data.isReady || filter.isSearching || screen.shown.length > 0) return <AgentsLoading />;
  if (screen.isFiltered) return <AgentsNoMatch scope={scope} hasChips={hasChips} />;
  return <AgentsNobody hasAgents={data.ids.length > 0} onAdd={onAdd} />;
}
