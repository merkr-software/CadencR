/** Marks a history gap's row content in the DOM, with the gap's id. */
export const HISTORY_GAP_ATTRIBUTE = "data-history-gap-id";
/** Set on a gap row when loaded history sits above it (the gap can fill downward). */
export const HISTORY_GAP_HAS_ABOVE_ATTRIBUTE = "data-history-gap-has-above";

/** A mounted row standing for a history gap (its content is the gap's element). */
export function isHistoryGapRow(row: Element): boolean {
  return row.firstElementChild?.hasAttribute(HISTORY_GAP_ATTRIBUTE) ?? false;
}
