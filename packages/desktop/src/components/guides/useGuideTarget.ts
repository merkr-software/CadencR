import { useLayoutEffect, useRef, useState } from "react";
import { findGuideAnchor } from "@/lib/guides/guide-anchor";
import type { GuideAnchorId } from "@/lib/guides/guide-types";
import { watchGuideAnchor } from "./watch-guide-anchor";

/** A page change and its lazy chunk fit in this. */
export const ANCHOR_SEARCH_MS = 4000;
/** Once the guide is on screen, its next element is there or is not coming. */
export const ANCHOR_NEXT_MS = 300;
/** An element that left is given this long to come back. */
export const ANCHOR_LOST_MS = 1000;

export interface GuideTarget {
  element: HTMLElement | null;
  rect: DOMRect | null;
  status: "searching" | "found" | "missing";
}

interface AnchoredTarget extends GuideTarget {
  anchor: GuideAnchorId | null;
}

const SEARCHING: GuideTarget = { element: null, rect: null, status: "searching" };
const MISSING: GuideTarget = { element: null, rect: null, status: "missing" };

function sameRect(a: DOMRect | null, b: DOMRect | null): boolean {
  if (!a || !b) return a === b;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

/**
 * Follows the element a step hangs on. `onGiveUp` is called once it has been
 * away too long (`searchMs` when it never was there), saying whether it was ever there; it is still watched after.
 */
export function useGuideTarget(
  anchor: GuideAnchorId,
  searchMs: number,
  onGiveUp: (wasFound: boolean) => void,
): GuideTarget {
  const [target, setTarget] = useState<AnchoredTarget>({ anchor: null, ...SEARCHING });
  const giveUpRef = useRef(onGiveUp);
  giveUpRef.current = onGiveUp;
  const searchMsRef = useRef(searchMs);
  searchMsRef.current = searchMs;

  // Before paint: an element already there never shows the card without it.
  useLayoutEffect(() => {
    let timer: number | null = null;
    let wasFound = false;
    const publish = (next: GuideTarget): void => {
      setTarget((current) =>
        current.anchor === anchor &&
        current.status === next.status &&
        current.element === next.element &&
        sameRect(current.rect, next.rect)
          ? current
          : { anchor, ...next },
      );
    };
    const stop = watchGuideAnchor(anchor, (element, rect) => {
      if (element) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        wasFound = true;
        publish({ element, rect, status: "found" });
      } else if (timer === null) {
        publish(SEARCHING);
        timer = window.setTimeout(
          () => {
            publish(MISSING);
            giveUpRef.current(wasFound);
          },
          wasFound ? ANCHOR_LOST_MS : searchMsRef.current,
        );
      }
    });
    return () => {
      stop();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [anchor]);

  if (target.anchor === anchor) return target;
  // One look as the step changes: going on to an element that is there must not
  // hide the card, and show the native browser view, for a render.
  const element = findGuideAnchor(anchor);
  return element ? { element, rect: element.getBoundingClientRect(), status: "found" } : SEARCHING;
}
