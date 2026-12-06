import type { SeasonSurfaceRect, SnowMound } from "./snow-types";

/**
 * Pure height-field operations on a single snowdrift. The simulation owns the
 * particles and the clock; everything here only reads and writes `heights`.
 *
 * Mass is counted in "height × columns": a flake of radius r adds
 * `r * SNOW_PER_RADIUS` to one column, a clump of radius R weighs
 * `clumpMass(R)` spread over the columns it was scooped from.
 */

export const FLOOR_ID = "__season_floor__";
/** Column height gained per unit of flake radius when a flake lands. */
export const SNOW_PER_RADIUS = 0.85;

const FLOOR_MAX_HEIGHT = 2.5;
const MIN_MOUND_HEIGHT = 2;
/** Drift ceiling relative to the box width, so small chips carry small caps. */
const HEIGHT_PER_WIDTH = 0.08;
/** How low a drift's ceiling dips between its rolling crests. */
const MIN_CAP_RATIO = 0.62;
/** Columns over which a drift tapers off toward each end of its box. */
const EDGE_RAMP_COLUMNS = 5;
/** A column with less free room than this counts as full. */
const FULL_EPSILON = 0.05;
/** Columns a landing flake may roll sideways to find room. */
const ROLL_RADIUS = 3;
/** Share of a column's ceiling above which the drift starts to give way. */
const LOAD_THRESHOLD_RATIO = 0.55;
/** Columns on each side of an avalanche's centre that a packet is scooped from. */
const SCOOP_SPAN = 3;
/** A scoop never takes more than this share of what its columns hold. */
const MAX_SCOOP_SHARE = 0.75;

export function columnCount(width: number, columnWidth: number): number {
  return Math.max(1, Math.ceil(width / columnWidth));
}

export function fitColumns(heights: number[], count: number): number[] {
  if (heights.length === count) return heights;
  const next = new Array<number>(count).fill(0);
  const shared = Math.min(heights.length, count);
  for (let i = 0; i < shared; i++) next[i] = heights[i];
  return next;
}

function hashId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 1000;
  return hash;
}

export function maxHeightFor(rect: SeasonSurfaceRect, ceiling: number): number {
  if (rect.id === FLOOR_ID) return Math.min(FLOOR_MAX_HEIGHT, ceiling);
  return Math.min(ceiling, Math.max(MIN_MOUND_HEIGHT, rect.width * HEIGHT_PER_WIDTH));
}

export function createMound(
  rect: SeasonSurfaceRect,
  columnWidth: number,
  ceiling: number,
): SnowMound {
  return {
    rect,
    columnWidth,
    heights: new Array<number>(columnCount(rect.width, columnWidth)).fill(0),
    maxHeight: maxHeightFor(rect, ceiling),
    seed: hashId(rect.id),
  };
}

export function columnIndexOf(mound: SnowMound, x: number): number {
  const col = Math.floor((x - mound.rect.x) / mound.columnWidth);
  return Math.max(0, Math.min(mound.heights.length - 1, col));
}

/** Weight of a clump of the given radius, in height × columns. */
export function clumpMass(radius: number, columnWidth: number): number {
  return (Math.PI * radius * radius) / columnWidth;
}

export function clumpRadius(mass: number, columnWidth: number): number {
  return Math.sqrt((mass * columnWidth) / Math.PI);
}

/**
 * Smooth per-column ceiling: rolling crests that taper toward both ends of the
 * box, so a loaded drift reads as a snow blanket instead of a flat slab.
 */
export function capAt(mound: SnowMound, col: number): number {
  const t = col + mound.seed;
  const wave = 0.5 + 0.28 * Math.sin(t * 0.21) + 0.22 * Math.sin(t * 0.083 + 1.7);
  const crest = MIN_CAP_RATIO + (1 - MIN_CAP_RATIO) * wave;
  const count = mound.heights.length;
  // Narrow boxes (a 4-column chip) taper over fewer columns so they keep a cap.
  const ramp = Math.max(1, Math.min(EDGE_RAMP_COLUMNS, count / 3));
  const fromEnd = Math.min(col, count - 1 - col) + 1;
  return mound.maxHeight * crest * Math.min(1, fromEnd / ramp);
}

function fillColumn(mound: SnowMound, col: number, amount: number): number {
  if (amount <= 0 || col < 0 || col >= mound.heights.length) return amount;
  const room = capAt(mound, col) - mound.heights[col];
  if (room <= FULL_EPSILON) return amount;
  const put = Math.min(room, amount);
  mound.heights[col] += put;
  return amount - put;
}

/**
 * Deposit snow at `col`, rolling it a few columns sideways to find room.
 * Returns what did not fit — the part of the drift that has to give way.
 */
export function addSnow(mound: SnowMound, col: number, amount: number): number {
  let left = fillColumn(mound, col, amount);
  for (let offset = 1; offset <= ROLL_RADIUS && left > 0; offset++) {
    left = fillColumn(mound, col - offset, left);
    left = fillColumn(mound, col + offset, left);
  }
  return left;
}

/**
 * Scoop up to `mass` of snow from the columns around `col`, taking the same
 * share from each so the drift dips rather than being cut. Returns the mass
 * actually taken.
 */
export function takeSnow(mound: SnowMound, col: number, mass: number): number {
  const lo = Math.max(0, col - SCOOP_SPAN);
  const hi = Math.min(mound.heights.length - 1, col + SCOOP_SPAN);
  let held = 0;
  for (let c = lo; c <= hi; c++) held += mound.heights[c];
  const take = Math.min(mass, held * MAX_SCOOP_SHARE);
  if (take <= 0) return 0;
  const keep = 1 - take / held;
  for (let c = lo; c <= hi; c++) mound.heights[c] *= keep;
  return take;
}

/**
 * How far the snow around `col` is past its comfortable load: 0 while the
 * local mean sits under the threshold, 1 once it reaches the column's ceiling.
 */
export function loadExcess(mound: SnowMound, col: number): number {
  const lo = Math.max(0, col - SCOOP_SPAN);
  const hi = Math.min(mound.heights.length - 1, col + SCOOP_SPAN);
  let sum = 0;
  for (let c = lo; c <= hi; c++) sum += mound.heights[c];
  const mean = sum / (hi - lo + 1);
  const cap = capAt(mound, col);
  const threshold = cap * LOAD_THRESHOLD_RATIO;
  if (mean <= threshold) return 0;
  return (mean - threshold) / Math.max(1e-6, cap - threshold);
}

/**
 * Let `amount` px of snow melt off every column, so a drift only stays a thin
 * dusting: it keeps up with the snowfall instead of growing into a blanket.
 */
export function meltMound(mound: SnowMound, amount: number): void {
  if (amount <= 0) return;
  const heights = mound.heights;
  for (let c = 0; c < heights.length; c++) heights[c] = Math.max(0, heights[c] - amount);
}

/** Sandpile relaxation: snow slides to a lower neighbour past `maxSlope`. */
export function relaxMound(mound: SnowMound, maxSlope: number): void {
  const heights = mound.heights;
  const last = heights.length - 1;
  for (let c = 0; c <= last; c++) {
    const h = heights[c];
    if (c > 0 && h - heights[c - 1] > maxSlope) {
      heights[c] -= 1;
      heights[c - 1] += 1;
    }
    if (c < last && h - heights[c + 1] > maxSlope) {
      heights[c] -= 1;
      heights[c + 1] += 1;
    }
  }
}
