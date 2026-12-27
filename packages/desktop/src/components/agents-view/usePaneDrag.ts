import {
  useCallback,
  useMemo,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { StripGeometry } from "@/lib/agents-view/pane-geometry";
import { gridTabAt, usePointerDrag, type PointerDrag } from "./usePointerDrag";

/** This close to the strip's edge, a drag scrolls it. */
const EDGE_SCROLL_ZONE = 36;
const EDGE_SCROLL_STEP = 14;

interface UsePaneDragArgs {
  scrollerRef: RefObject<HTMLDivElement | null>;
  geometry: StripGeometry | null;
  enabled: boolean;
  onSwap: (id: number, overId: number) => void;
  onSendToGrid: (id: number, gridId: number) => void;
}

/**
 * Drag a pane by its title onto another one: they trade places. Onto a grid's
 * tab: it joins that grid too. The pane under the pointer comes from the layout,
 * not from the DOM, so an embedded page (an iframe) in a pane can't swallow the
 * drag.
 */
export function usePaneDrag({
  scrollerRef,
  geometry,
  enabled,
  onSwap,
  onSendToGrid,
}: UsePaneDragArgs): PointerDrag {
  const { drag, ghostRef, startDrag } = usePointerDrag({
    targetAt: (id, x, y) => {
      const scroller = scrollerRef.current;
      if (!scroller) return null;
      const box = scroller.getBoundingClientRect();
      if (y < box.top) return gridTabAt(x, y);
      scrollAtEdge(scroller, box, x);
      const overId = paneAt(geometry, scroller, box, { id, x, y });
      return overId === null ? null : { kind: "agent", id: overId };
    },
    onDrop: (id, target) => (target.kind === "grid" ? onSendToGrid : onSwap)(id, target.id),
  });
  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: number): void => {
      if (enabled) startDrag(event, id);
    },
    [enabled, startDrag],
  );
  return useMemo(() => ({ drag, ghostRef, startDrag: start }), [drag, ghostRef, start]);
}

function scrollAtEdge(scroller: HTMLElement, box: DOMRect, x: number): void {
  if (x > box.right - EDGE_SCROLL_ZONE) scroller.scrollLeft += EDGE_SCROLL_STEP;
  else if (x < box.left + EDGE_SCROLL_ZONE) scroller.scrollLeft -= EDGE_SCROLL_STEP;
}

/** The pane under the pointer, other than the one being dragged. */
function paneAt(
  geometry: StripGeometry | null,
  scroller: HTMLElement,
  box: DOMRect,
  { id, x, y }: { id: number; x: number; y: number },
): number | null {
  if (!geometry) return null;
  const inView = x - box.left;
  const top = y - box.top;
  const { lead } = geometry;
  if (lead && inView < geometry.start) return lead.id === id ? null : lead.id;
  const left = inView + scroller.scrollLeft;
  const pane = geometry.panes.find(
    (candidate) =>
      candidate.id !== lead?.id &&
      left >= candidate.left &&
      left <= candidate.left + candidate.width &&
      top >= candidate.top &&
      top <= candidate.top + candidate.height,
  );
  return !pane || pane.id === id ? null : pane.id;
}
