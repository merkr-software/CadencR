import { useEffect, useRef, type RefObject } from "react";
import { LONG_PRESS_MS } from "@/hooks/useTouchLongPress";
import { SWIPE_THRESHOLD_PX } from "@/hooks/useSwipeGesture";
import { isIos } from "@/lib/is-ios";

/**
 * How far from the left edge (px) a drag belongs to this recognizer on iOS,
 * which starts its own swipe-back up to 56px in (measured in Safari on iOS 27),
 * much further than a strip laid over the content could cover without eating
 * taps. Elsewhere only the strip counts.
 */
const IOS_ZONE_PX = 60;
/**
 * Rightward travel (px) that claims the drag: enough to tell it from the
 * jitter that starts a vertical scroll, early enough to stop iOS: at 10px, a
 * fast diagonal swipe still went back.
 */
const CLAIM_PX = 6;
/** Controls dragged sideways: a drag on one must not open anything as well. */
const SLIDER_SELECTOR = '[data-slot="slider"], input[type="range"]';

type Phase = "idle" | "pending" | "claimed";

interface EdgeSwipeOptions {
  /** Listen at all. Pass `false` to leave the screen edge to the browser. */
  enabled: boolean;
  /** Whether the swipe has something to open; if not, it is only kept from the browser. */
  armed: boolean;
  onSwipe: () => void;
}

/**
 * Recognizes a swipe in from the left screen edge and keeps the browser from
 * reading it as "back". Put the returned ref on a strip along the edge: its
 * parent is the area whose content the swipe may start on. Elsewhere (a sheet
 * or a dialog, rendered outside that area, or an open drawer's panel) the drag
 * opens nothing, but does not leave the page either.
 *
 * Only a claimed drag is cancelled, so past the strip, taps and vertical
 * scrolls that start in the zone go through. A block that scrolls sideways does
 * not get the drag: left to iOS, it would go back there too. The `touchmove`
 * listener has to be on the document, non-passive, before the touch begins: iOS
 * decides at `touchstart` whether a page may cancel the gesture, and ignores one
 * added from there. Other systems skip that cost: the strip's `touch-action`
 * is enough for them.
 *
 * A touch inside an iframe never reaches this document: over one, only the
 * strip itself works.
 */
export function useEdgeSwipe({
  enabled,
  armed,
  onSwipe,
}: EdgeSwipeOptions): RefObject<HTMLDivElement | null> {
  const stripRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ armed, onSwipe });
  useEffect(() => {
    latest.current = { armed, onSwipe };
  }, [armed, onSwipe]);

  useEffect((): (() => void) | void => {
    if (!enabled) return;
    const ios = isIos();
    let phase: Phase = "idle";
    let opens = false;
    let startX = 0;
    let startY = 0;
    let startedAt = 0;

    const handleStart = (event: TouchEvent): void => {
      phase = "idle";
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) return;
      const strip = stripRef.current;
      if (!(ios && touch.clientX < IOS_ZONE_PX) && event.target !== strip) return;
      // Nothing under the strip can scroll or be pressed: no need to tell it apart.
      phase = event.target === strip ? "claimed" : "pending";
      opens = latest.current.armed && startsOnPage(event.target, strip);
      startX = touch.clientX;
      startY = touch.clientY;
      startedAt = event.timeStamp;
    };

    const handleMove = (event: TouchEvent): void => {
      if (phase === "idle") return;
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) {
        phase = "idle";
        return;
      }
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (phase === "pending") {
        phase = classify(dx, dy, event.timeStamp - startedAt);
        if (phase !== "claimed") return;
      }
      if (ios && event.cancelable) event.preventDefault();
      if (!opens || dx < SWIPE_THRESHOLD_PX || dx <= dy) return;
      opens = false;
      latest.current.onSwipe();
    };

    const handleEnd = (): void => {
      phase = "idle";
    };

    const passive = { capture: true, passive: true };
    const cancelling = { capture: true, passive: !ios };
    document.addEventListener("touchstart", handleStart, passive);
    document.addEventListener("touchmove", handleMove, cancelling);
    document.addEventListener("touchend", handleEnd, passive);
    document.addEventListener("touchcancel", handleEnd, passive);
    return () => {
      document.removeEventListener("touchstart", handleStart, passive);
      document.removeEventListener("touchmove", handleMove, cancelling);
      document.removeEventListener("touchend", handleEnd, passive);
      document.removeEventListener("touchcancel", handleEnd, passive);
    };
  }, [enabled]);

  return stripRef;
}

/** Whether the touch began on the page itself: not on a sheet over it, in a drawer or on a slider. */
function startsOnPage(target: EventTarget | null, strip: HTMLElement | null): boolean {
  if (!(target instanceof Element) || !strip?.parentElement?.contains(target)) return false;
  return target.closest(`[data-drawer-panel], ${SLIDER_SELECTOR}`) === null;
}

/** Ours once it clearly goes right; the browser's once it goes any other way. */
function classify(dx: number, dy: number, heldMs: number): Phase {
  if (heldMs > LONG_PRESS_MS) return "idle";
  if (dx >= CLAIM_PX && dx > dy) return "claimed";
  return Math.max(-dx, dy) >= CLAIM_PX ? "idle" : "pending";
}
