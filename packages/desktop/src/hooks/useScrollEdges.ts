import { useEffect, useState } from "react";
import { watchSize } from "./useContentOverflow";

export interface ScrollEdges {
  /** Some content is hidden before the visible part. */
  start: boolean;
  /** Some content is hidden after the visible part. */
  end: boolean;
}

type ScrollAxis = "horizontal" | "vertical";

const NONE: ScrollEdges = { start: false, end: false };

function measureEdges(element: Element, axis: ScrollAxis, previous: ScrollEdges): ScrollEdges {
  const [offset, hidden] =
    axis === "vertical"
      ? [element.scrollTop, element.scrollHeight - element.clientHeight]
      : [element.scrollLeft, element.scrollWidth - element.clientWidth];
  // Offsets are fractional on scaled displays: a pixel is not hidden content.
  const start = offset > 1;
  const end = hidden - offset > 1;
  return start === previous.start && end === previous.end ? previous : { start, end };
}

/**
 * On which sides a scroller hides content, kept current as it
 * scrolls and as it or its first child changes size. Re-renders only when the
 * answer changes. `ref` goes on the scroller.
 */
export function useScrollEdges(axis: ScrollAxis = "horizontal"): {
  ref: (element: HTMLElement | null) => void;
  /** What `ref` was given. */
  element: HTMLElement | null;
  edges: ScrollEdges;
} {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [edges, setEdges] = useState<ScrollEdges>(NONE);
  useEffect(() => {
    if (!element) return;
    const measure = (): void => setEdges((previous) => measureEdges(element, axis, previous));
    const stops = [watchSize(element, measure)];
    const content = element.firstElementChild;
    if (content) stops.push(watchSize(content, measure));
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      stops.forEach((stop) => stop());
      element.removeEventListener("scroll", measure);
    };
  }, [element, axis]);
  return { ref: setElement, element, edges };
}
