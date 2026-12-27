import type { DisplayItem } from "@/types/agent-stream";
import {
  followKey,
  rowsInRange,
  type MountedRows,
  type RowHeights,
  type RowRange,
} from "./row-range";

export interface MountPlan extends MountedRows {
  range: RowRange;
}

/** The rows of the transcript to mount for `range`, which moves along with its key row. */
export function mountPlan(
  rows: readonly DisplayItem[],
  heights: RowHeights<DisplayItem>,
  range: RowRange,
): MountPlan {
  const moved = followKey(range, rows, heights);
  const lastGap = moved.sinceGap ? rows.findLastIndex((row) => row.kind === "gap") : 0;
  return { ...rowsInRange(rows, heights, moved, Math.max(0, lastGap)), range: moved };
}
