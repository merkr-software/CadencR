/**
 * Pure geometry behind the season-mode garlands: swags hung between hooks,
 * sampled by arc length, plus deterministic placement of pine needles,
 * ornaments and bulbs along them. No DOM, no React — the SVG components only
 * draw what these functions return, and the output depends on the seed alone so
 * the garland doesn't reshuffle when the window is resized.
 */

export interface Point {
  x: number;
  y: number;
}

/** One quadratic Bézier piece of a swag, hung between two hooks. */
export interface SwagCurve {
  from: Point;
  control: Point;
  to: Point;
}

export interface PathSample extends Point {
  /** Unit tangent, pointing along the swag. */
  tx: number;
  ty: number;
  /** Index of the swag piece the sample lies on. */
  curve: number;
  /** Distance travelled along the whole path (px). */
  distance: number;
}

export interface NeedlePaths {
  dark: string;
  mid: string;
  light: string;
}

export interface Ornament {
  kind: "bauble" | "berries";
  x: number;
  y: number;
  r: number;
  colorIndex: number;
}

export interface Bulb {
  x: number;
  y: number;
  /** Rotation in degrees: bulbs hang almost straight down, with a little play. */
  tilt: number;
  colorIndex: number;
  /** Seconds to rewind the twinkle by, so neighbours are out of step. */
  delay: number;
  pattern: 0 | 1 | 2;
}

const ARC_SUBDIVISIONS = 32;
const NEEDLES_PER_SIDE = 2;
/** Keep ornaments and bulbs this far (px) from a hook, where the bow sits. */
const HOOK_CLEARANCE = 20;

const round = (n: number): number => Math.round(n * 10) / 10;

/** Small seeded PRNG (mulberry32): same seed, same garland. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One PRNG per swag piece, so adding a piece never reshuffles the others. */
function perCurveRng(seed: number): (curve: number) => () => number {
  const rngs: Array<() => number> = [];
  return (curve) => (rngs[curve] ??= mulberry32(seed + curve * 977));
}

/**
 * Hooks every `span` px at height `y`. The first hook sits at `-phase` and the
 * last at or beyond `width`, so the swags always reach the right edge; a
 * positive `phase` starts them off-screen to the left, a negative one inside.
 */
export function evenHooks(width: number, span: number, phase: number, y: number): Point[] {
  const hooks: Point[] = [];
  for (let x = -phase; x < width + span; x += span) hooks.push({ x, y });
  return hooks;
}

/**
 * Swags hung through consecutive hooks. The control point is pushed down by
 * twice the sag, which puts the lowest point of each piece `sag` px below the
 * chord between its hooks.
 */
export function swagThrough(
  hooks: readonly Point[],
  sagAt: (index: number) => number,
): SwagCurve[] {
  const curves: SwagCurve[] = [];
  for (let i = 0; i < hooks.length - 1; i++) {
    const from = hooks[i];
    const to = hooks[i + 1];
    const control = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 + sagAt(i) * 2 };
    curves.push({ from, control, to });
  }
  return curves;
}

export function curvePoint(curve: SwagCurve, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * curve.from.x + 2 * u * t * curve.control.x + t * t * curve.to.x,
    y: u * u * curve.from.y + 2 * u * t * curve.control.y + t * t * curve.to.y,
  };
}

function curveTangent(curve: SwagCurve, t: number): Point {
  const u = 1 - t;
  const dx = 2 * u * (curve.control.x - curve.from.x) + 2 * t * (curve.to.x - curve.control.x);
  const dy = 2 * u * (curve.control.y - curve.from.y) + 2 * t * (curve.to.y - curve.control.y);
  const length = Math.hypot(dx, dy) || 1;
  return { x: dx / length, y: dy / length };
}

/** SVG path data (`M … Q … Q …`) following every swag piece in order. */
export function curvePath(curves: readonly SwagCurve[]): string {
  if (curves.length === 0) return "";
  let d = `M${round(curves[0].from.x)} ${round(curves[0].from.y)}`;
  for (const { control, to } of curves) {
    d += `Q${round(control.x)} ${round(control.y)} ${round(to.x)} ${round(to.y)}`;
  }
  return d;
}

/** Cumulative arc length at t = i / ARC_SUBDIVISIONS, used to space samples evenly. */
function arcTable(curve: SwagCurve): number[] {
  const table = [0];
  let previous = curvePoint(curve, 0);
  for (let i = 1; i <= ARC_SUBDIVISIONS; i++) {
    const point = curvePoint(curve, i / ARC_SUBDIVISIONS);
    table.push(table[i - 1] + Math.hypot(point.x - previous.x, point.y - previous.y));
    previous = point;
  }
  return table;
}

function parameterAt(table: readonly number[], length: number): number {
  let i = 1;
  while (i < table.length - 1 && table[i] < length) i++;
  const span = table[i] - table[i - 1] || 1;
  return (i - 1 + (length - table[i - 1]) / span) / ARC_SUBDIVISIONS;
}

/** Points spaced `step` px apart along the swags, with their tangents. */
export function sampleCurves(curves: readonly SwagCurve[], step: number): PathSample[] {
  const samples: PathSample[] = [];
  let travelled = 0;
  curves.forEach((curve, index) => {
    const table = arcTable(curve);
    const length = table[table.length - 1];
    for (let s = 0; s < length; s += step) {
      const t = parameterAt(table, s);
      const point = curvePoint(curve, t);
      const tangent = curveTangent(curve, t);
      samples.push({
        x: point.x,
        y: point.y,
        tx: tangent.x,
        ty: tangent.y,
        curve: index,
        distance: travelled + s,
      });
    }
    travelled += length;
  });
  return samples;
}

function nearHook(x: number, hooks: readonly Point[]): boolean {
  return hooks.some((hook) => Math.abs(hook.x - x) < HOOK_CLEARANCE);
}

/**
 * Short pine needles fanning out of the rope on both sides, grouped by shade
 * so the whole garland draws as three paths instead of thousands of elements.
 */
export function buildNeedles(samples: readonly PathSample[], seed: number): NeedlePaths {
  const rngFor = perCurveRng(seed);
  const paths: NeedlePaths = { dark: "", mid: "", light: "" };
  for (const s of samples) {
    const rng = rngFor(s.curve);
    for (const side of [-1, 1]) {
      for (let k = 0; k < NEEDLES_PER_SIDE; k++) {
        const nx = -s.ty * side;
        const ny = s.tx * side;
        const lean = (rng() - 0.3) * 1.3;
        const dx = nx + s.tx * lean;
        const dy = ny + s.ty * lean;
        const norm = Math.hypot(dx, dy) || 1;
        const start = 0.4 + rng() * 1.8;
        const length = 3 + rng() * 3.6;
        const shade = rng();
        const key = shade < 0.4 ? "dark" : shade < 0.8 ? "mid" : "light";
        const x = s.x + nx * start;
        const y = s.y + ny * start;
        paths[key] +=
          `M${round(x)} ${round(y)}l${round((dx / norm) * length)} ${round((dy / norm) * length)}`;
      }
    }
  }
  return paths;
}

/**
 * Baubles and berry clusters nestled in the rope, never on top of a bow.
 * `colorCount` is the size of the bauble palette the renderer draws with.
 */
export function placeOrnaments(
  samples: readonly PathSample[],
  hooks: readonly Point[],
  colorCount: number,
  seed: number,
): Ornament[] {
  const rngFor = perCurveRng(seed);
  const ornaments: Ornament[] = [];
  let nextBauble = 55;
  let nextBerries = 28;
  for (const s of samples) {
    if (nearHook(s.x, hooks)) continue;
    const rng = rngFor(s.curve);
    if (s.distance >= nextBauble) {
      nextBauble = s.distance + 70 + rng() * 60;
      ornaments.push({
        kind: "bauble",
        x: s.x,
        y: s.y,
        r: 3.3 + rng() * 1.1,
        colorIndex: Math.floor(rng() * colorCount),
      });
    } else if (s.distance >= nextBerries) {
      nextBerries = s.distance + 38 + rng() * 40;
      ornaments.push({ kind: "berries", x: s.x, y: s.y, r: 1.5, colorIndex: 0 });
    }
  }
  return ornaments;
}

/**
 * Bulbs hung every ~`spacing` px under the wire. Neighbours never share a
 * colour, each gets its own twinkle pattern and phase, and none sits on a hook.
 */
export function placeBulbs(
  samples: readonly PathSample[],
  hooks: readonly Point[],
  spacing: number,
  colorCount: number,
  seed: number,
): Bulb[] {
  const rngFor = perCurveRng(seed);
  const bulbs: Bulb[] = [];
  let next = spacing * 0.5;
  let previousColor = -1;
  for (const s of samples) {
    if (s.distance < next) continue;
    const rng = rngFor(s.curve);
    next = s.distance + spacing * (0.85 + rng() * 0.3);
    if (nearHook(s.x, hooks)) continue;
    let colorIndex = Math.floor(rng() * colorCount);
    if (colorIndex === previousColor) colorIndex = (colorIndex + 1) % colorCount;
    previousColor = colorIndex;
    bulbs.push({
      x: s.x,
      y: s.y,
      tilt: (rng() - 0.5) * 14,
      colorIndex,
      delay: rng() * 4,
      pattern: Math.floor(rng() * 3) as 0 | 1 | 2,
    });
  }
  return bulbs;
}
