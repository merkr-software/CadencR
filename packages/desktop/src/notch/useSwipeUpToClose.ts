import { useCallback, useState, type WheelEvent } from "react";
import type { IslandMode } from "./notch-island-layout";
import type { NotchFeed } from "./useNotchFeed";

/** Upward travel, past the end of any scroll, that folds the island away (px). */
const CLOSE_TRAVEL_PX = 56;
/** A pause this long between wheel events starts a new gesture. */
const GESTURE_GAP_MS = 180;

export interface WheelSample {
  /** Vertical travel in px; positive moves the content up, toward the notch. */
  deltaY: number;
  /** Event time in ms. */
  at: number;
  /**
   * Whether the event belongs elsewhere (it scrolls a list, zooms, goes
   * sideways, or came before the island opened). Asked only while it matters.
   */
  claimed: () => boolean;
}

/**
 * Follows wheel gestures and says when one should close the island. A gesture
 * that was claimed once (a list scroll and its momentum, or one that began
 * before the island opened) never closes it: only a deliberate push does.
 */
export function createSwipeUpTracker(): (sample: WheelSample) => boolean {
  let lastAt = Number.NEGATIVE_INFINITY;
  let armed = false;
  let travel = 0;
  return ({ deltaY, at, claimed }) => {
    if (at - lastAt > GESTURE_GAP_MS) {
      armed = true;
      travel = 0;
    }
    lastAt = at;
    if (!armed) return false;
    if (claimed()) {
      armed = false;
      return false;
    }
    travel = Math.max(0, travel + deltaY);
    if (travel < CLOSE_TRAVEL_PX) return false;
    armed = false;
    return true;
  };
}

/** Whether the wheel scrolls an element between `target` and `boundary` instead. */
export function scrollsWithin(target: EventTarget, boundary: Element, deltaY: number): boolean {
  if (deltaY === 0) return false;
  let element = target instanceof Element ? target : null;
  for (; element && element !== boundary; element = element.parentElement) {
    if (element.scrollHeight <= element.clientHeight) continue;
    const { overflowY } = getComputedStyle(element);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const { scrollTop, clientHeight, scrollHeight } = element;
    if (deltaY > 0 ? scrollTop + clientHeight < scrollHeight - 1 : scrollTop > 0) return true;
  }
  return false;
}

/**
 * Swiping up on the open island folds it back into the notch once nothing
 * under the pointer is left to scroll. A peek folded away is done with, as
 * with its close button. (Chromium reports wheel deltas in pixels.)
 */
export function useSwipeUpToClose(
  feed: NotchFeed,
  mode: IslandMode,
): (event: WheelEvent<HTMLElement>) => void {
  const { engaged, peek, closePeek, release } = feed;
  const [track] = useState(() => createSwipeUpTracker());
  // Not before the hover intent: a scroll already under way when a peek pops up is not for it.
  const open = engaged && (mode === "peek" || mode === "expanded");
  return useCallback(
    (event: WheelEvent<HTMLElement>) => {
      const { deltaX, deltaY, ctrlKey, target, currentTarget } = event;
      const claimed = () =>
        !open ||
        ctrlKey || // pinch-to-zoom
        Math.abs(deltaX) > Math.abs(deltaY) ||
        scrollsWithin(target, currentTarget, deltaY);
      if (!track({ deltaY, at: event.timeStamp, claimed })) return;
      if (mode === "peek" && peek) closePeek(peek.id);
      else release();
    },
    [closePeek, mode, open, peek, release, track],
  );
}
