import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent } from "react";
import { closeToast } from "@/lib/toast/store";
import type { ToastRecord } from "@/lib/toast/types";

export type SwipeDirection = "left" | "right" | "up";

/** Past this many pixels, or a flick this fast, the toast is let go. */
const THROW_DISTANCE = 44;
/** Upwards the finger soon leaves the screen: the pill sits at its very top. */
const THROW_UP_DISTANCE = 14;
const THROW_SPEED = 0.35;
/** Under it a press is a tap, not a swipe. */
const SLOP = 6;

interface Drag {
  x: number;
  y: number;
  startedAt: number;
  axis: "x" | "y" | null;
}

/**
 * Throw a toast away with a finger. A mouse has the close button instead, so
 * that dragging over a message selects its text. Spread what it returns on the
 * card.
 */
export function useToastSwipe({ id, leaving }: ToastRecord, directions: readonly SwipeDirection[]) {
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // Shown again while it was flying out: back in its place.
  useLayoutEffect(() => {
    if (!leaving) card.current?.style.removeProperty("translate");
  }, [leaving]);

  /** How far the toast follows the finger: nowhere it can't be thrown. */
  const travel = (event: PointerEvent<HTMLElement>, { x, y, axis }: Drag): number => {
    const distance = axis === "x" ? event.clientX - x : event.clientY - y;
    const direction = axis === "y" ? "up" : distance < 0 ? "left" : "right";
    return directions.includes(direction) && !(axis === "y" && distance > 0) ? distance : 0;
  };
  const settle = (element: HTMLElement): void => {
    drag.current = null;
    element.removeAttribute("data-swiping");
    element.style.removeProperty("translate");
  };
  // The browser keeps the gestures the toast doesn't use (scrolling a long list of them).
  const style: CSSProperties = { touchAction: directions.includes("up") ? "none" : "pan-y" };

  return {
    ref: card,
    style,
    onPointerDown(event: PointerEvent<HTMLElement>): void {
      // React also brings the presses on a menu the toast opened over the page.
      const onCard = event.target instanceof Node && event.currentTarget.contains(event.target);
      if (event.pointerType === "mouse" || !onCard) return;
      drag.current = { x: event.clientX, y: event.clientY, startedAt: event.timeStamp, axis: null };
    },
    onPointerMove(event: PointerEvent<HTMLElement>): void {
      const current = drag.current;
      if (!current) return;
      const [dx, dy] = [event.clientX - current.x, event.clientY - current.y].map(Math.abs);
      if (current.axis === null) {
        if (Math.max(dx, dy) < SLOP) return;
        current.axis = dx > dy ? "x" : "y";
        // From here on the button under the finger no longer gets its click.
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.setAttribute("data-swiping", "");
      }
      const distance = travel(event, current);
      event.currentTarget.style.translate =
        current.axis === "x" ? `${distance}px 0` : `0 ${distance}px`;
    },
    onPointerUp(event: PointerEvent<HTMLElement>): void {
      const current = drag.current;
      const element = event.currentTarget;
      if (!current?.axis) {
        drag.current = null;
        return;
      }
      const distance = travel(event, current);
      const enough = current.axis === "y" ? THROW_UP_DISTANCE : THROW_DISTANCE;
      const speed = Math.abs(distance) / Math.max(1, event.timeStamp - current.startedAt);
      if (Math.abs(distance) < enough && speed < THROW_SPEED) {
        settle(element);
        return;
      }
      drag.current = null;
      element.removeAttribute("data-swiping");
      element.style.translate =
        current.axis === "x" ? `${Math.sign(distance) * 110}% 0` : "0 -120%";
      closeToast(id);
    },
    onPointerCancel(event: PointerEvent<HTMLElement>): void {
      settle(event.currentTarget);
    },
  };
}
