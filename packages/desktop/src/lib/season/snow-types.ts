export interface SeasonSurfaceRect {
  id: string;
  /** Viewport x of the left end of the span snow can rest on. */
  x: number;
  /** Viewport y of the surface's top edge — where snow piles up. */
  y: number;
  width: number;
  /**
   * The surface isn't what the user is focused on (an inactive conversation, an
   * unfocused pane): flakes pass straight through it and whatever snow it
   * already carries slides off in packets.
   */
  inert?: boolean;
  /**
   * The scroller this surface lives in. When that scroller is moved hard the
   * snow on all of its surfaces is shaken off together.
   */
  group?: string;
}

/**
 * What a particle is: a plain `flake` falling from the sky, a `clump` — a
 * packet of snow that broke off a drift and falls to the box below — or a
 * short-lived puff of `powder` thrown up when a clump hits.
 */
export type SnowFlakeKind = "flake" | "clump" | "powder";

export interface SnowFlake {
  kind: SnowFlakeKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  fallSpeed: number;
  swayPhase: number;
  swaySpeed: number;
  swayAmp: number;
  alpha: number;
  /** Chance (0–1) that the flake sticks when it first touches a surface. */
  stick: number;
  /** Top edge (y) of the lowest surface this flake already sailed past. */
  passedY: number;
  /** Seconds left to live; infinite for particles that end by landing. */
  life: number;
}

export interface SnowMound {
  rect: SeasonSurfaceRect;
  columnWidth: number;
  /** Accumulated snow height in px per column along the surface's top edge. */
  heights: number[];
  /** Tallest drift this surface may carry; narrow boxes carry smaller ones. */
  maxHeight: number;
  /** Phase offset so neighbouring boxes get different drift silhouettes. */
  seed: number;
}

/**
 * How hard it snows, as multipliers the simulation reads. The five steps the
 * sidebar reglette offers are built from this (see `season-intensity.ts`), and
 * the simulation keeps the shape rather than the step so a drag can retune a
 * running storm without restarting it.
 */
export interface SeasonIntensityProfile {
  /** Multiplier on the number of flakes the sky holds. */
  density: number;
  /** Multiplier on a falling flake's terminal speed. */
  fallSpeed: number;
  /** Multiplier on how wide a flake swings as it falls. */
  sway: number;
  /** Steady sideways drift (px/s) that turns a snowfall into a blizzard. */
  wind: number;
  /** Multiplier on how deep a drift may pile on a box. */
  moundHeight: number;
}

export interface SnowSimulationOptions {
  width: number;
  height: number;
  columnWidth?: number;
  maxMoundHeight?: number;
  maxSlope?: number;
  /** Snow melting off every drift, in px/s. */
  meltPerSecond?: number;
  /** Injectable RNG so tests are deterministic. Defaults to Math.random. */
  random?: () => number;
}
