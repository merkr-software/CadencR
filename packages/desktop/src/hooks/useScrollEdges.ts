import { useEffect, useState, type CSSProperties } from "react";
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

/**
 * Fades the content out on the sides that hide some: gone at `clear` from the
 * edge, whole at `solid`. A mask, since what is behind can be translucent.
 */
export function scrollEdgeFade(
  { start, end }: ScrollEdges,
  clear: string,
  solid: string,
): CSSProperties | undefined {
  if (!start && !end) return undefined;
  const from = start ? `transparent ${clear}, black ${solid}` : "black 0";
  const to = end ? `black calc(100% - ${solid}), transparent calc(100% - ${clear})` : "black 100%";
  return { maskImage: `linear-gradient(to right, ${from}, ${to})` };
}
