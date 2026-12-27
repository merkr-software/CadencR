import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { isInteractiveTarget } from "@/components/agent-prompt-focus";
import { useLatestRef } from "@/hooks/useLatestRef";
import type { StripGeometry } from "@/lib/agents-view/pane-geometry";

/** Less than this is a click on the title, not a drag. */
const DRAG_THRESHOLD = 6;
/** This close to the strip's edge, a drag scrolls it. */
const EDGE_SCROLL_ZONE = 36;
const EDGE_SCROLL_STEP = 14;
const GHOST_OFFSET = 12;

interface DragState {
  id: number;
  overId: number | null;
}

interface DragSession {
  id: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  frame: number;
}

export interface PaneDrag {
  drag: DragState | null;
  /** The chip that follows the pointer; positioned without a render. */
  ghostRef: RefObject<HTMLDivElement | null>;
  startDrag: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

/**
 * Drag a pane by its title onto another one: they trade places. The pane under
 * the pointer comes from the layout, not from the DOM, so an embedded page
 * (an iframe) in a pane can't swallow the drag.
 */
export function usePaneDrag({
  scrollerRef,
  geometry,
  enabled,
  onSwap,
}: {
  scrollerRef: RefObject<HTMLDivElement | null>;
  geometry: StripGeometry | null;
  enabled: boolean;
  onSwap: (id: number, overId: number) => void;
}): PaneDrag {
  const [drag, setDrag] = useState<DragState | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const latest = useLatestRef({ geometry, onSwap });
  useEffect(() => () => cleanupRef.current?.(), []);

  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: number): void => {
      const scroller = scrollerRef.current;
      const isMouse = event.pointerType === "mouse" || event.pointerType === "pen";
      if (!enabled || !scroller || !isMouse || event.button !== 0) return;
      if (event.target instanceof Element && isInteractiveTarget(event.target)) return;
      const handle = event.currentTarget;
      const { pointerId } = event;
      const session: DragSession = {
        id,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        frame: 0,
      };
      const step = (): void => {
        const box = scroller.getBoundingClientRect();
        placeGhost(ghostRef.current, session);
        scrollAtEdge(scroller, box, session.x);
        const overId = paneAt(latest.current.geometry, scroller, box, session);
        setDrag((current) =>
          current?.overId === overId && current.id === id ? current : { id, overId },
        );
        session.frame = requestAnimationFrame(step);
      };
      const onMove = (move: PointerEvent): void => {
        session.x = move.clientX;
        session.y = move.clientY;
        const distance = Math.hypot(session.x - session.startX, session.y - session.startY);
        if (session.moved || distance < DRAG_THRESHOLD) return;
        session.moved = true;
        handle.setPointerCapture(pointerId);
        window.getSelection()?.removeAllRanges();
        step();
      };
      const finish = (drop: boolean): void => {
        cleanupRef.current?.();
        if (!drop || !session.moved) return;
        const box = scroller.getBoundingClientRect();
        const overId = paneAt(latest.current.geometry, scroller, box, session);
        if (overId !== null) latest.current.onSwap(id, overId);
      };
      const onUp = (): void => finish(true);
      const onCancel = (): void => finish(false);
      const onKeyDown = (key: KeyboardEvent): void => {
        if (key.key !== "Escape" || !session.moved) return;
        key.preventDefault();
        key.stopPropagation();
        finish(false);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown, { capture: true });
      cleanupRef.current = () => {
        cancelAnimationFrame(session.frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown, { capture: true });
        cleanupRef.current = null;
        setDrag(null);
      };
    },
    [enabled, scrollerRef],
  );
  return useMemo(() => ({ drag, ghostRef, startDrag }), [drag, startDrag]);
}

function placeGhost(ghost: HTMLDivElement | null, { x, y }: DragSession): void {
  if (!ghost) return;
  const left = Math.min(x + GHOST_OFFSET, window.innerWidth - ghost.offsetWidth - GHOST_OFFSET);
  const top = Math.min(y + GHOST_OFFSET, window.innerHeight - ghost.offsetHeight - GHOST_OFFSET);
  ghost.style.transform = `translate(${left}px, ${top}px)`;
  ghost.style.visibility = "visible";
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
  { id, x, y }: DragSession,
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
