import { useCallback, useState } from "react";

import type { Stop } from "./stops";

/** Walks through what is left to read, around the end and back. */
export function useStops(
  stops: Stop[],
  go: (path: string, selector: string) => void,
): { place: number | null; step: (by: 1 | -1) => void } {
  const [at, setAt] = useState<{ selector: string; index: number } | null>(null);
  const place = at ? stops.findIndex(({ selector }) => selector === at.selector) : -1;
  const step = useCallback(
    (by: 1 | -1) => {
      const next = nextOf(by, place, at?.index ?? null, stops.length);
      const stop = stops[next];
      if (!stop) return;
      setAt({ selector: stop.selector, index: next });
      go(stop.path, stop.selector);
    },
    [at, go, place, stops],
  );
  return { place: place < 0 ? null : place, step };
}

/** `left`: where the reader was, when that one was settled and is no longer in the list. */
export function nextOf(by: 1 | -1, place: number, left: number | null, total: number): number {
  if (total === 0) return -1;
  const start = left === null ? (by === 1 ? 0 : -1) : by === 1 ? left : left - 1;
  return ((place < 0 ? start : place + by) + total) % total;
}
