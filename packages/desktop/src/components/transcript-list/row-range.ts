/**
 * Which rows of the transcript are mounted.
 *
 * Everything is measured from the transcript's **end**, like the scroll offset
 * of its bottom-anchored scroller (`TranscriptList`): a row's distance from
 * the end does not depend on the rows above it, so an estimate that proves
 * wrong up there, or a history page landing there, moves nothing below.
 */

/** A stretch of the transcript to keep mounted, in px from the end of its rows. */
export interface RowRange {
  /** Edge nearest the end. */
  near: number;
  /** Edge nearest the start. */
  far: number;
  /**
   * A row on screen and its distance from the end when the range was set. Rows
   * inserted under it since (a streamed reply, a history gap filling below the
   * reader) move it further from the end, and the range follows it.
   */
  key: string | null;
  keyDistance: number;
  /**
   * Nothing is mounted before the last history gap: a turn of folded steps can
   * leave that gap on screen as a conversation opens, and the messages before
   * it would only be pushed away as it fills. Until the reader leaves the end.
   */
  sinceGap: boolean;
}

/** A view's height before it is laid out, when the window does not tell either. */
const VIEW_FALLBACK_PX = 800;

/** The end of the transcript, a screen of it: what an opening conversation shows first. */
export function openingRange(height = globalThis.innerHeight || VIEW_FALLBACK_PX): RowRange {
  return { near: 0, far: height, key: null, keyDistance: 0, sinceGap: true };
}

/** The mounted rows, `[start, end)`, and the room the others take on each side. */
export interface MountedRows {
  start: number;
  end: number;
  above: number;
  below: number;
}

export interface KeyedRow {
  key: string;
}

/** Heights of the rows: measured once mounted, estimated until then. */
export class RowHeights<Row extends KeyedRow> {
  private readonly measured = new Map<string, number>();

  constructor(private readonly estimate: (row: Row) => number) {}

  of(row: Row): number {
    return this.measured.get(row.key) ?? this.estimate(row);
  }

  /** Records a row's height; returns whether it is a new one. */
  set(key: string, height: number): boolean {
    if (this.measured.get(key) === height) return false;
    this.measured.set(key, height);
    return true;
  }

  clear(): void {
    this.measured.clear();
  }

  /** Total height of the rows after `index`. */
  below(rows: readonly Row[], index: number): number {
    let height = 0;
    for (let i = rows.length - 1; i > index; i -= 1) height += this.of(rows[i]);
    return height;
  }
}

/** `range` moved along with its key row, which rows inserted under it pushed away from the end. */
export function followKey<Row extends KeyedRow>(
  range: RowRange,
  rows: readonly Row[],
  heights: RowHeights<Row>,
): RowRange {
  if (range.key === null) return range;
  const index = rows.findLastIndex((row) => row.key === range.key);
  if (index < 0) return range;
  const keyDistance = heights.below(rows, index);
  const moved = keyDistance - range.keyDistance;
  if (moved === 0) return range;
  return { ...range, near: range.near + moved, far: range.far + moved, keyDistance };
}

/**
 * The rows `range` covers, none before `first`. Never none while there are
 * rows: something must be there to measure.
 */
export function rowsInRange<Row extends KeyedRow>(
  rows: readonly Row[],
  heights: RowHeights<Row>,
  { near, far }: Pick<RowRange, "near" | "far">,
  first = 0,
): MountedRows {
  let index = rows.length;
  let below = 0;
  while (index > 1) {
    const height = heights.of(rows[index - 1]);
    if (below + height > near) break;
    below += height;
    index -= 1;
  }
  const end = index;
  let distance = below;
  while (index > first && (index === end || distance < far)) {
    index -= 1;
    distance += heights.of(rows[index]);
  }
  const start = index;
  let above = 0;
  while (index > 0) {
    index -= 1;
    above += heights.of(rows[index]);
  }
  return { start, end, above, below };
}

/** What is on screen, in px from the end of the rows. */
export interface VisibleSpan {
  near: number;
  far: number;
  /** Distance from the end to the transcript's first row's top. */
  total: number;
}

/** Rows are kept mounted this many viewports past each edge of the view. */
const OVERSCAN_VIEWPORTS = 1.5;
/** Room left past an edge before more rows are mounted there. */
const REFILL_VIEWPORTS = 1;
/** Rows leave once this far, so a small scroll back and forth remounts nothing. */
const KEEP_VIEWPORTS = 3;
/** Mounted at most past an edge in one commit, unless the view itself lacks rows. */
const STEP_VIEWPORTS = 0.5;

export type Edges = Pick<RowRange, "near" | "far">;

function clampTo(view: VisibleSpan, distance: number): number {
  return Math.min(Math.max(distance, 0), view.total);
}

/** Whether part of the view has no mounted row: a fling or a jump outran them. */
export function lacksRows(range: Edges, view: VisibleSpan): boolean {
  return range.near > clampTo(view, view.near) || range.far < clampTo(view, view.far);
}

/** Whether the rows mounted past an edge of the view are running out. */
export function needsRefill(range: Edges, view: VisibleSpan): boolean {
  const ahead = (view.far - view.near) * REFILL_VIEWPORTS;
  return (
    range.near > clampTo(view, view.near - ahead) || range.far < clampTo(view, view.far + ahead)
  );
}

/** `range` without the rows left mounted far from a view now at rest. */
export function trimmedRange(range: Edges, view: VisibleSpan): Edges {
  const overscan = (view.far - view.near) * OVERSCAN_VIEWPORTS;
  return {
    near: Math.max(range.near, view.near - overscan),
    far: Math.min(range.far, view.far + overscan),
  };
}

/**
 * The next range to mount for what is on screen. It covers a view that lacks
 * rows at once, and otherwise grows a step at a time, so scrolling never
 * mounts a screenful of rows in one frame.
 */
export function nextRange(current: Edges, view: VisibleSpan): Edges {
  const height = view.far - view.near;
  const step = height * STEP_VIEWPORTS;
  let { near, far } = current;
  // Outrun altogether: none of the rows between here and there is wanted.
  if (far < view.near || near > view.far) ({ near, far } = view);
  if (lacksRows(current, view)) {
    near = Math.min(near, view.near - step);
    far = Math.max(far, view.far + step);
  } else if (needsRefill(current, view)) {
    const overscan = height * OVERSCAN_VIEWPORTS;
    near = Math.min(near, Math.max(view.near - overscan, near - step));
    far = Math.max(far, Math.min(view.far + overscan, far + step));
  }
  const keep = height * KEEP_VIEWPORTS;
  return {
    near: clampTo(view, Math.max(near, view.near - keep)),
    far: Math.max(clampTo(view, Math.min(far, view.far + keep)), Math.min(far, height)),
  };
}
