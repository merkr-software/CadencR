import { useEffect, useState } from "react";
import { watchSize } from "./useContentOverflow";

export interface ScrollEdges {
  /** Some content is hidden before the visible part. */
  start: boolean;
  /** Some content is hidden after the visible part. */
  end: boolean;
}

const NONE: ScrollEdges = { start: false, end: false };

function measureEdges(element: Element, previous: ScrollEdges): ScrollEdges {
  const hidden = element.scrollWidth - element.clientWidth;
  // Offsets are fractional on scaled displays: a pixel is not hidden content.
  const start = element.scrollLeft > 1;
  const end = hidden - element.scrollLeft > 1;
  return start === previous.start && end === previous.end ? previous : { start, end };
}

/**
 * On which sides a horizontal scroller hides content, kept current as it
 * scrolls and as it or its first child changes size. Re-renders only when the
 * answer changes. `ref` goes on the scroller.
 */
export function useScrollEdges(): {
  ref: (element: HTMLElement | null) => void;
  /** What `ref` was given. */
  element: HTMLElement | null;
  edges: ScrollEdges;
} {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [edges, setEdges] = useState<ScrollEdges>(NONE);
  useEffect(() => {
    if (!element) return;
    const measure = (): void => setEdges((previous) => measureEdges(element, previous));
    const stops = [watchSize(element, measure)];
    const content = element.firstElementChild;
    if (content) stops.push(watchSize(content, measure));
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      stops.forEach((stop) => stop());
      element.removeEventListener("scroll", measure);
    };
  }, [element]);
  return { ref: setElement, element, edges };
}
