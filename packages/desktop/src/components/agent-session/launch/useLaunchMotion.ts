import { useLayoutEffect, useRef, type RefObject } from "react";
import { animationsDisabled } from "@/lib/animations/animations-disabled";

/** `--ease-fluid`: scripted animations take no CSS variable. */
const EASE_FLUID = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Rows the graph moved when it gained or lost others glide to their new place.
 * Each move adds to the one under way, so a second one does not restart it.
 */
export function useRowGlide(graph: RefObject<HTMLElement | null>, enabled: boolean): void {
  const places = useRef(new WeakMap<Element, number>());
  // After every render: what can move a row is spread over the whole graph.
  useLayoutEffect(() => {
    if (!enabled || !graph.current) return;
    for (const row of graph.current.querySelectorAll<HTMLElement>(".launch-row")) {
      const before = places.current.get(row);
      const now = row.offsetTop;
      places.current.set(row, now);
      if (before === undefined || before === now || animationsDisabled()) continue;
      row.animate?.([{ transform: `translateY(${before - now}px)` }, { transform: "none" }], {
        duration: 280,
        easing: EASE_FLUID,
        composite: "add",
      });
    }
  });
}

/**
 * The graph folds as the first row lands under it: that row, and the working
 * cursor, show once they are in place instead of riding up with the fold.
 */
export function useFirstRowEntrance(launch: RefObject<HTMLElement | null>, live: boolean): void {
  const wasLive = useRef(live);
  useLayoutEffect(() => {
    const folds = wasLive.current && !live;
    wasLive.current = live;
    if (!folds || animationsDisabled()) return;
    const row = launch.current?.closest("[data-row-key]");
    // The transcript's footer follows the box its rows are in.
    const rows = row?.closest(".transcript-rows-clip");
    const arriving = [row?.nextElementSibling, rows?.nextElementSibling];
    for (const element of arriving) {
      element?.animate?.([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], {
        duration: 360,
        easing: "ease-out",
      });
    }
  }, [launch, live]);
}
