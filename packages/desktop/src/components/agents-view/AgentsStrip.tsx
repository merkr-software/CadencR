import { memo, useMemo, type ReactElement, type RefObject } from "react";
import { PANE_GAP, type PaneRect, type StripGeometry } from "@/lib/agents-view/pane-geometry";
import { AgentPane } from "./AgentPane";
import { AgentsEdgePills } from "./AgentsEdgePills";
import { AgentsGutters } from "./AgentsGutters";
import { DragGhost } from "./DragGhost";
import type { AgentsActions } from "./useAgentsActions";
import type { AgentsData } from "./useAgentsData";
import { usePaneDrag } from "./usePaneDrag";
import type { StripScroll } from "./useStripScroll";

interface AgentsStripProps {
  scrollerRef: RefObject<HTMLDivElement | null>;
  geometry: StripGeometry;
  data: AgentsData;
  activeId: number | null;
  zoomedId: number | null;
  /** The agent just created here: its message field takes the focus. */
  newId: number | null;
  scroll: StripScroll;
  actions: AgentsActions;
}

/** The panes, side by side on a strip that scrolls sideways. */
export const AgentsStrip = memo(function AgentsStrip({
  scrollerRef,
  geometry,
  data,
  activeId,
  zoomedId,
  newId,
  scroll,
  actions,
}: AgentsStripProps): ReactElement {
  const isZoomed = zoomedId !== null;
  const { drag, ghostRef, startDrag } = usePaneDrag({
    scrollerRef,
    geometry,
    enabled: !isZoomed,
    onSwap: actions.swap,
    onSendToGrid: actions.sendTo,
  });
  // The DOM keeps one order whatever the places: moving an element in it would
  // reload the pages its conversation embeds.
  const panes = useMemo(() => [...geometry.panes].sort((a, b) => a.id - b.id), [geometry.panes]);
  const dragged = drag && data.features.get(drag.id);
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        tabIndex={-1}
        data-agents-strip
        data-zoomed={isZoomed || undefined}
        onScroll={scroll.onScroll}
        style={{ scrollPaddingInlineStart: geometry.start, scrollPaddingInlineEnd: PANE_GAP }}
        className="agents-strip h-full w-full outline-none"
      >
        <div
          // `flow-root`: the large pane's margin moves it, not everything here.
          className="relative flow-root h-full"
          style={{ width: isZoomed ? "100%" : geometry.contentWidth }}
        >
          <SnapMarkers geometry={geometry} />
          {panes.map((pane) => {
            const feature = data.features.get(pane.id);
            const project = feature && data.projects.get(feature.project_id);
            if (!feature || !project) return null;
            const zoomed = pane.id === zoomedId;
            return (
              <AgentPane
                key={pane.id}
                feature={feature}
                project={project}
                rect={zoomed ? wholeView(geometry) : pane}
                isActive={pane.id === activeId}
                isInView={scroll.inView.has(pane.id)}
                isZoomed={zoomed}
                isCovered={isZoomed && !zoomed}
                isLead={geometry.lead?.id === pane.id}
                hasLead={geometry.lead !== null}
                isLive={scroll.live.has(pane.id)}
                // Only while the user is in it: it must not take the keyboard
                // back when it returns to the screen later.
                isNew={pane.id === newId && pane.id === activeId}
                isDragged={drag?.id === pane.id}
                isDropTarget={drag?.over?.kind === "agent" && drag.over.id === pane.id}
                actions={actions}
                onTitlePointerDown={startDrag}
              />
            );
          })}
          {!isZoomed && <AgentsGutters geometry={geometry} />}
        </div>
      </div>
      {!isZoomed && (
        <AgentsEdgePills
          outOfView={scroll.outOfView}
          start={geometry.start}
          features={data.features}
          goTo={actions.goTo}
        />
      )}
      {dragged && <DragGhost ref={ghostRef} feature={dragged} />}
    </div>
  );
});

function wholeView({ width, height }: StripGeometry): PaneRect {
  return {
    id: 0,
    left: PANE_GAP,
    top: PANE_GAP,
    width: width - 2 * PANE_GAP,
    height: height - 2 * PANE_GAP,
  };
}

/**
 * Where the scroll settles: one marker per column place. The panes themselves
 * can't be the snap targets, they slide when they trade places.
 */
const SnapMarkers = memo(function SnapMarkers({
  geometry,
}: {
  geometry: StripGeometry;
}): ReactElement {
  return (
    <>
      {geometry.columns.map((column, index) => (
        <span
          // The place, not the agent in it.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          aria-hidden="true"
          className="agents-strip-snap"
          style={{ left: column.left, width: column.width }}
        />
      ))}
    </>
  );
});
