import { useEffect, useRef, type RefObject } from "react";

/** Horizontal travel (px) before a drag counts as a swipe. */
export const SWIPE_THRESHOLD_PX = 48;
/** Vertical drift (px) that reclassifies the drag as a scroll and aborts it. */
const MAX_VERTICAL_DRIFT_PX = 40;

interface SwipeGestureOptions {
  /** Attach the listeners. Pass `false` to leave the element inert. */
  enabled: boolean;
  onSwipe: () => void;
}

/**
 * Recognizes a one-finger swipe to the left on the returned element. A swipe in
 * from the screen edge is `useEdgeSwipe`'s.
 *
 * Deliberately a threshold-and-fire recognizer rather than a finger-tracking
 * drag: the drawer it drives is a CSS transition, so there is no partial
 * position to interpolate and no animation frame work per touchmove.
 */
export function useSwipeGesture({
  enabled,
  onSwipe,
}: SwipeGestureOptions): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  // Kept in a ref so a caller passing an inline arrow doesn't re-bind the
  // listeners (and drop an in-flight gesture) on every render.
  const onSwipeRef = useRef(onSwipe);
  useEffect(() => {
    onSwipeRef.current = onSwipe;
  }, [onSwipe]);

  useEffect((): (() => void) | void => {
    const el = ref.current;
    if (!el || !enabled) return;

    let startX = 0;
    let startY = 0;
    let tracking = false;

    const handleStart = (event: TouchEvent): void => {
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) {
        tracking = false;
        return;
      }
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
    };

    const handleMove = (event: TouchEvent): void => {
      const touch = event.touches[0];
      if (!tracking || !touch) return;
      if (Math.abs(touch.clientY - startY) > MAX_VERTICAL_DRIFT_PX) {
        tracking = false;
        return;
      }
      if (startX - touch.clientX >= SWIPE_THRESHOLD_PX) {
        tracking = false;
        onSwipeRef.current();
      }
    };

    const handleEnd = (): void => {
      tracking = false;
    };

    el.addEventListener("touchstart", handleStart, { passive: true });
    el.addEventListener("touchmove", handleMove, { passive: true });
    el.addEventListener("touchend", handleEnd, { passive: true });
    el.addEventListener("touchcancel", handleEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", handleStart);
      el.removeEventListener("touchmove", handleMove);
      el.removeEventListener("touchend", handleEnd);
      el.removeEventListener("touchcancel", handleEnd);
    };
  }, [enabled]);

  return ref;
}
