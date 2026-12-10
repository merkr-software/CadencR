import { useState } from "react";

/** Rows Virtuoso renders past the visible ones, whatever their height. */
export const MIN_OVERSCAN_ROWS = { top: 4, bottom: 3 };
/** A list this short is rendered whole from either end: one row in view, the rest overscan. */
const ROWS_RENDERED_FROM_EITHER_END = 1 + Math.min(MIN_OVERSCAN_ROWS.top, MIN_OVERSCAN_ROWS.bottom);
const OPEN_ON_LAST_ROW = { index: "LAST", align: "end" } as const;

/**
 * Where the list opens, read once as it mounts (Virtuoso reads it then only).
 *
 * Opening on the last row costs a hidden list: Virtuoso keeps it under
 * `visibility: hidden` until its scroll there has rested, four frames after
 * its first measure and then 150 ms without a row landing, a wait each new
 * row restarts. A new thread mounts the list on its first prompt, with the
 * reply landing row after row: its prompt and first words stayed hidden about
 * 300 ms. A list rendered whole from either end has no rows to skip: it opens
 * on its top, and the scroll hook's bottom pin, working on measured rows only,
 * lays it where the last row would have. Only behind the tail preview, which
 * covers those pins: in view (an embedded card) they would show, the top of an
 * overflowing reply first, then the follow glide carrying it to the bottom.
 */
export function useInitialTopRow(
  rowCount: number,
  behindPreview: boolean,
): typeof OPEN_ON_LAST_ROW | undefined {
  const [initial] = useState(() =>
    behindPreview && rowCount <= ROWS_RENDERED_FROM_EITHER_END ? undefined : OPEN_ON_LAST_ROW,
  );
  return initial;
}
