/**
 * Where each pane of the agents page sits. Panes fill columns, top to bottom
 * then left to right, on a strip that scrolls sideways; a pane is never cut in
 * height. Pure: the page measures its viewport, everything else (the map, the
 * edge pills, the keyboard, what is mounted) is read from the result, never
 * from the DOM, so an animation in flight can't give a wrong answer.
 *
 * Panes stand on whole pixels: a rounded border between two pixels is painted
 * over both, at half strength, and reads thicker or fainter than its neighbours.
 */

export const AGENTS_LAYOUTS = ["grid", "columns", "lead"] as const;
export type AgentsLayout = (typeof AGENTS_LAYOUTS)[number];
export type PaneDirection = "left" | "right" | "up" | "down";

export const PANE_GAP = 8;
/**
 * The lead pane masks the gap around it, where the others scroll (`AgentPane`).
 * The first of them stands clear of that mask, by the ring it wears when active.
 */
const RING_WIDTH = 1;
/** The narrowest a pane gets on its own: below it the page shows fewer columns. */
const MIN_FITTED_WIDTH = 300;
/** The narrowest a pane gets when the user drags its edge. */
const MIN_DRAGGED_WIDTH = 240;
/** Two rows need this much height to leave each conversation readable. */
const MIN_TWO_ROW_HEIGHT = 480;
/** A lead pane needs room for the others beside it. */
const MIN_LEAD_WIDTH = 700;
const LEAD_SHARE = 0.57;
const LEAD_SIDE_ROWS = 3;
const MIN_SPLIT = 0.25;

export interface StripInput {
  ids: readonly number[];
  width: number;
  height: number;
  layout: AgentsLayout;
  /** The most columns on screen at once. */
  columns: number;
  leadId: number | null;
  /** A column's width over the default one, by the agent at its top. */
  widths: Readonly<Record<number, number>>;
  /** A two-row column's top share of the height, by the agent at its top. */
  splits: Readonly<Record<number, number>>;
}

export interface PaneRect {
  id: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface StripColumn {
  ids: readonly number[];
  left: number;
  width: number;
}

export interface StripGeometry {
  panes: readonly PaneRect[];
  columns: readonly StripColumn[];
  /** The pane that stays in place while the others scroll beside it. */
  lead: { id: number; width: number } | null;
  /** Where the scrolling columns start in the viewport. */
  start: number;
  /** The width of a column nobody resized. */
  baseWidth: number;
  contentWidth: number;
  width: number;
  height: number;
}

export function computeStrip(input: StripInput): StripGeometry {
  const { ids, width, height } = input;
  const leadId = leadOf(input);
  const leadWidth = leadId === null ? 0 : Math.round((width - 3 * PANE_GAP) * LEAD_SHARE);
  const start = leadId === null ? PANE_GAP : leadWidth + 2 * PANE_GAP + RING_WIDTH;
  const rest = leadId === null ? ids : ids.filter((id) => id !== leadId);
  const { rows, visibleColumns } = fitRows(input, rest.length, leadId !== null);
  const baseWidth =
    (width - start - PANE_GAP - (visibleColumns - 1) * PANE_GAP) / Math.max(1, visibleColumns);

  const widths = leadId === null ? input.widths : {};
  const factors: number[] = [];
  for (let index = 0; index < rest.length; index += rows) factors.push(widths[rest[index]] ?? 1);
  const scale = factors.length <= visibleColumns ? fillingScale(factors) : 1;

  let left = start;
  const columns = factors.map((factor, index): StripColumn => {
    const right = left + Math.max(MIN_DRAGGED_WIDTH, baseWidth * factor * scale);
    const ids = rest.slice(index * rows, (index + 1) * rows);
    const column = { ids, left: Math.round(left), width: wholePixels(left, right) };
    left = right + PANE_GAP;
    return column;
  });
  const inner = height - 2 * PANE_GAP;
  const panes = columns.flatMap((column) => stackPanes(column, inner, input.splits));
  if (leadId !== null) {
    panes.unshift({ id: leadId, left: PANE_GAP, top: PANE_GAP, width: leadWidth, height: inner });
  }
  return {
    panes,
    columns,
    lead: leadId === null ? null : { id: leadId, width: leadWidth },
    start,
    baseWidth,
    contentWidth: Math.max(width, left),
    width,
    height,
  };
}

/**
 * Columns that all fit share the whole width, in the proportions the user gave
 * them: a neighbour that left takes no room with it, and leaves none empty.
 */
function fillingScale(factors: readonly number[]): number {
  const total = factors.reduce((sum, factor) => sum + factor, 0);
  return total > 0 ? factors.length / total : 1;
}

function leadOf({ ids, layout, leadId, width }: StripInput): number | null {
  if (layout !== "lead" || ids.length < 2 || width < MIN_LEAD_WIDTH) return null;
  return leadId !== null && ids.includes(leadId) ? leadId : ids[0];
}

function fitRows(
  { width, height, layout, columns }: StripInput,
  count: number,
  hasLead: boolean,
): { rows: number; visibleColumns: number } {
  if (hasLead) return { rows: Math.max(1, Math.min(LEAD_SIDE_ROWS, count)), visibleColumns: 1 };
  const fitted = Math.floor((width - PANE_GAP) / (MIN_FITTED_WIDTH + PANE_GAP));
  const fit = Math.max(1, Math.min(columns, fitted));
  const rows = layout !== "grid" || count <= fit || height < MIN_TWO_ROW_HEIGHT ? 1 : 2;
  return { rows, visibleColumns: Math.max(1, Math.min(fit, Math.ceil(count / rows))) };
}

function stackPanes(
  { ids, left, width }: StripColumn,
  inner: number,
  splits: StripInput["splits"],
): PaneRect[] {
  const usable = inner - (ids.length - 1) * PANE_GAP;
  const split = ids.length === 2 ? (splits[ids[0]] ?? 0.5) : null;
  let top = PANE_GAP;
  return ids.map((id, row) => {
    const share = split === null ? 1 / ids.length : row === 0 ? split : 1 - split;
    const bottom = top + usable * share;
    const pane = { id, left, top: Math.round(top), width, height: wholePixels(top, bottom) };
    top = bottom + PANE_GAP;
    return pane;
  });
}

/** The size between two edges once each is on a pixel: the gaps keep theirs. */
function wholePixels(from: number, to: number): number {
  return Math.round(to) - Math.round(from);
}

// ---------------------------------------------------------------------------
// Reading the strip at a scroll position
// ---------------------------------------------------------------------------

/** A pane's left and right edges in the viewport; null when it isn't on the strip. */
export function paneSpan(
  geometry: StripGeometry,
  id: number,
  scrollLeft: number,
): { from: number; to: number } | null {
  if (geometry.lead?.id === id) {
    return { from: PANE_GAP, to: PANE_GAP + geometry.lead.width };
  }
  const column = geometry.columns.find((candidate) => candidate.ids.includes(id));
  if (!column) return null;
  const from = column.left - scrollLeft;
  return { from, to: from + column.width };
}

/**
 * The scroll position that shows `id` whole, or null when it already is. Always
 * one where a column starts: the strip snaps to those, and would leave any other.
 */
export function scrollTargetFor(
  geometry: StripGeometry,
  id: number,
  scrollLeft: number,
): number | null {
  if (geometry.lead?.id === id) return null;
  const span = paneSpan(geometry, id, scrollLeft);
  if (!span) return null;
  const end = geometry.width - PANE_GAP;
  if (span.from >= geometry.start - 1 && span.to <= end + 1) return null;
  const width = span.to - span.from;
  const atLeft = span.from + scrollLeft - geometry.start;
  const alignLeft = span.from < geometry.start || width > end - geometry.start;
  const needed = alignLeft ? atLeft : span.to + scrollLeft - end;
  const target =
    geometry.columns
      .map((column) => column.left - geometry.start)
      .find((start) => start >= needed - 1) ?? atLeft;
  return Math.max(0, Math.min(geometry.contentWidth - geometry.width, target));
}

/** The panes within `margin` of what the viewport shows, the lead included. */
export function panesNear(
  geometry: StripGeometry,
  scrollLeft: number,
  margin: number,
): readonly number[] {
  return geometry.panes
    .filter(({ id }) => {
      const span = paneSpan(geometry, id, scrollLeft);
      return span !== null && span.to > -margin && span.from < geometry.width + margin;
    })
    .map((pane) => pane.id);
}

/** Less of a pane than this in view, and its state can't be read there. */
const EDGE_PEEK = 90;

/** Of `ids`, those out of view on each side, in place order. */
export function panesOutOfView(
  geometry: StripGeometry,
  ids: readonly number[],
  scrollLeft: number,
): { left: readonly number[]; right: readonly number[] } {
  const left: number[] = [];
  const right: number[] = [];
  for (const id of ids) {
    if (geometry.lead?.id === id) continue;
    const span = paneSpan(geometry, id, scrollLeft);
    if (!span) continue;
    if (span.from > geometry.width - EDGE_PEEK) right.push(id);
    else if (span.to < geometry.start - PANE_GAP + EDGE_PEEK) left.push(id);
  }
  return { left, right };
}

/** The pane next to `id` in that direction, or null at the edge. */
export function neighbourOf(
  geometry: StripGeometry,
  id: number | null,
  direction: PaneDirection,
): number | null {
  const { columns, lead } = geometry;
  if (lead && lead.id === id) return direction === "right" ? (columns[0]?.ids[0] ?? null) : null;
  const columnIndex = columns.findIndex((column) => id !== null && column.ids.includes(id));
  if (columnIndex < 0) return lead?.id ?? columns[0]?.ids[0] ?? null;
  const { ids } = columns[columnIndex];
  const row = ids.findIndex((candidate) => candidate === id);
  if (direction === "up" || direction === "down") {
    return ids[row + (direction === "down" ? 1 : -1)] ?? null;
  }
  const next = columns[columnIndex + (direction === "right" ? 1 : -1)];
  if (next) return next.ids[Math.min(row, next.ids.length - 1)];
  return direction === "left" ? (lead?.id ?? null) : null;
}

// ---------------------------------------------------------------------------
// Dragging a gutter
// ---------------------------------------------------------------------------

/**
 * The columns' width factors when the gutter after `index` moves by `delta`:
 * two of them change, the others are given as they stand on screen.
 */
export function dragColumnGutter(
  geometry: StripGeometry,
  index: number,
  delta: number,
): Record<number, number> {
  const before = geometry.columns[index];
  const after = geometry.columns[index + 1];
  if (!before || !after) return {};
  const total = before.width + after.width;
  const width = clamp(before.width + delta, MIN_DRAGGED_WIDTH, total - MIN_DRAGGED_WIDTH);
  const factors: Record<number, number> = {};
  for (const column of geometry.columns) {
    const next = column === before ? width : column === after ? total - width : column.width;
    factors[column.ids[0]] = next / geometry.baseWidth;
  }
  return factors;
}

/** The top pane's new share when the gutter inside column `index` moves by `delta`. */
export function dragRowGutter(
  geometry: StripGeometry,
  index: number,
  delta: number,
): Record<number, number> {
  const topId = geometry.columns[index]?.ids[0];
  const top = geometry.panes.find((pane) => pane.id === topId);
  if (topId === undefined || !top) return {};
  const usable = geometry.height - 3 * PANE_GAP;
  return { [topId]: clamp((top.height + delta) / usable, MIN_SPLIT, 1 - MIN_SPLIT) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

// ---------------------------------------------------------------------------
// The map
// ---------------------------------------------------------------------------

export interface StripMap {
  cells: readonly PaneRect[];
  width: number;
  /** Where the scrolling columns start on the map, after the lead. */
  start: number;
}

const MAP_LEAD_WIDTH = 34;
const MAP_COLUMN_WIDTH = 26;

/** The strip in miniature: every pane at its place, to scale in width. */
export function computeMap(geometry: StripGeometry, height: number, maxWidth: number): StripMap {
  const start = geometry.lead ? MAP_LEAD_WIDTH : 0;
  const unit = Math.min(
    MAP_COLUMN_WIDTH,
    (maxWidth - start) / Math.max(1, geometry.columns.length),
  );
  const cells: PaneRect[] = [];
  if (geometry.lead) cells.push({ id: geometry.lead.id, left: 0, top: 0, width: start, height });
  let left = start;
  for (const column of geometry.columns) {
    const width = unit * Math.max(0.6, column.width / geometry.baseWidth);
    const cellHeight = height / column.ids.length;
    column.ids.forEach((id, row) => {
      cells.push({ id, left, top: row * cellHeight, width, height: cellHeight });
    });
    left += width;
  }
  return { cells, width: left, start };
}

/** The part of the map the viewport shows; null when it shows everything. */
export function mapFrame(
  geometry: StripGeometry,
  map: StripMap,
  scrollLeft: number,
): { left: number; width: number } | null {
  if (geometry.contentWidth <= geometry.width + 2) return null;
  const scrolled = geometry.contentWidth - geometry.start;
  const span = map.width - map.start;
  return {
    left: map.start + (scrollLeft / scrolled) * span,
    width: Math.min(span, ((geometry.width - geometry.start) / scrolled) * span),
  };
}
