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

/** Less than this is a click, not a drag. */
const DRAG_THRESHOLD = 6;
const GHOST_OFFSET = 12;

/** Where an agent can be let go: on another one, on a grid's tab, on the list, after the last. */
export interface DropTarget {
  kind: "agent" | "grid" | "list" | "end";
  id: number;
}

interface PointerDragArgs {
  /** What is under the pointer; asked at each frame while an agent is dragged. */
  targetAt: (id: number, x: number, y: number) => DropTarget | null;
  onDrop: (id: number, target: DropTarget) => void;
}

export interface PointerDrag {
  drag: { id: number; over: DropTarget | null } | null;
  /** The chip that follows the pointer; positioned without a render. */
  ghostRef: RefObject<HTMLDivElement | null>;
  startDrag: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

let isDragging = false;

/** Whether an agent is being dragged: Escape then only lets go of it. */
export function isDraggingAgent(): boolean {
  return isDragging;
}

/**
 * Drag an agent with the mouse or a pen, from anywhere but a control. Escape
 * lets go of it where it was.
 */
export function usePointerDrag(args: PointerDragArgs): PointerDrag {
  const [drag, setDrag] = useState<PointerDrag["drag"]>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const latest = useLatestRef(args);
  useEffect(() => () => cleanupRef.current?.(), []);
  useMarkedTab(drag?.over ?? null);

  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: number): void => {
      const isMouse = event.pointerType === "mouse" || event.pointerType === "pen";
      if (!isMouse || event.button !== 0) return;
      if (event.target instanceof Element && isInteractiveTarget(event.target)) return;
      const handle = event.currentTarget;
      const { pointerId, clientX: startX, clientY: startY } = event;
      let [x, y] = [startX, startY];
      let moved = false;
      let frame = 0;
      const step = (): void => {
        placeGhost(ghostRef.current, x, y);
        const over = latest.current.targetAt(id, x, y);
        setDrag((current) =>
          current?.id === id && isSameTarget(current.over, over) ? current : { id, over },
        );
        frame = requestAnimationFrame(step);
      };
      const onMove = (move: PointerEvent): void => {
        [x, y] = [move.clientX, move.clientY];
        if (moved || Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD) return;
        moved = true;
        isDragging = true;
        handle.setPointerCapture(pointerId);
        window.getSelection()?.removeAllRanges();
        step();
      };
      const finish = (drop: boolean): void => {
        cleanupRef.current?.();
        if (!moved) return;
        const target = drop ? latest.current.targetAt(id, x, y) : null;
        if (target) latest.current.onDrop(id, target);
      };
      const onUp = (): void => {
        if (moved) ignoreClick();
        finish(true);
      };
      const onCancel = (): void => finish(false);
      const onKeyDown = (key: KeyboardEvent): void => {
        if (key.key !== "Escape" || !moved) return;
        key.preventDefault();
        key.stopPropagation();
        // The button is still down: the click comes once it is released.
        window.addEventListener("pointerup", ignoreClick, { capture: true, once: true });
        finish(false);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown, { capture: true });
      cleanupRef.current = () => {
        cancelAnimationFrame(frame);
        isDragging = false;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown, { capture: true });
        cleanupRef.current = null;
        setDrag(null);
      };
    },
    [latest],
  );
  return useMemo(() => ({ drag, ghostRef, startDrag }), [drag, startDrag]);
}

function isSameTarget(a: DropTarget | null, b: DropTarget | null): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}

function placeGhost(ghost: HTMLDivElement | null, x: number, y: number): void {
  if (!ghost) return;
  const left = Math.min(x + GHOST_OFFSET, window.innerWidth - ghost.offsetWidth - GHOST_OFFSET);
  const top = Math.min(y + GHOST_OFFSET, window.innerHeight - ghost.offsetHeight - GHOST_OFFSET);
  ghost.style.transform = `translate(${left}px, ${top}px)`;
  ghost.style.visibility = "visible";
}

/** The release of a drag is also a click on what it started from. */
function ignoreClick(): void {
  const ignore = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", ignore, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", ignore, { capture: true }), 0);
}

/** The grid whose tab is under the pointer: the tabs are in the header, out of the strip. */
export function gridTabAt(x: number, y: number): DropTarget | null {
  const tab = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-grid-tab]");
  return tab ? { kind: "grid", id: Number(tab.dataset.gridTab) } : null;
}

/** The header doesn't follow a drag: its tab is marked in place. */
function useMarkedTab(over: DropTarget | null): void {
  const gridId = over?.kind === "grid" ? over.id : null;
  useEffect(() => {
    if (gridId === null) return undefined;
    const tab = document.querySelector<HTMLElement>(`[data-grid-tab="${gridId}"]`);
    if (tab) tab.dataset.dropTarget = "true";
    return () => {
      if (tab) delete tab.dataset.dropTarget;
    };
  }, [gridId]);
}
