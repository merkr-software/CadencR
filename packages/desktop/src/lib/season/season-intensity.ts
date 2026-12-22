import type { SeasonIntensityProfile } from "./snow-types";

/**
 * How hard the season-mode snow falls, in the five steps the sidebar reglette
 * walks: a handful of flakes, two calmer snowfalls, then a storm and a
 * Canadian blizzard. Persisted as the step number in the `season_intensity`
 * workspace setting. A missing or unreadable value means step 3.
 *
 * Step 3 is the snowfall season mode has always drawn: a multiplier of 1
 * everywhere and no wind. An install that never touched the reglette therefore
 * looks exactly as it did before it existed.
 */
export const SEASON_INTENSITY_STEPS = [1, 2, 3, 4, 5] as const;

export type SeasonIntensity = (typeof SEASON_INTENSITY_STEPS)[number];

export const MIN_SEASON_INTENSITY: SeasonIntensity = SEASON_INTENSITY_STEPS[0];
export const MAX_SEASON_INTENSITY: SeasonIntensity = SEASON_INTENSITY_STEPS[4];
export const DEFAULT_SEASON_INTENSITY: SeasonIntensity = 3;

/** Neutral multipliers: the calm snowfall of step 3. */
export const CALM_INTENSITY: SeasonIntensityProfile = {
  density: 1,
  fallSpeed: 1,
  sway: 1,
  wind: 0,
  moundHeight: 1,
};

/**
 * Each step is a superset of the one below it in every dimension: more flakes,
 * falling faster, swinging wider, drifting further and piling deeper. Wind
 * stays at zero through the calm steps and only appears once the snow is meant
 * to read as a storm.
 *
 * The top of the scale is deliberately out of proportion: a Canadian blizzard
 * has to be a whiteout, not a slightly thicker snowfall. At 32x the calm count
 * a full-screen window holds close to a thousand flakes at once, which is what
 * makes the last step read as a different weather rather than a slider nudge.
 */
const PROFILES: Record<SeasonIntensity, SeasonIntensityProfile> = {
  1: { density: 0.3, fallSpeed: 0.8, sway: 0.8, wind: 0, moundHeight: 0.5 },
  2: { density: 0.55, fallSpeed: 0.9, sway: 0.9, wind: 0, moundHeight: 0.75 },
  3: CALM_INTENSITY,
  4: { density: 4.5, fallSpeed: 1.25, sway: 1.4, wind: 55, moundHeight: 1.5 },
  5: { density: 32, fallSpeed: 1.8, sway: 2.1, wind: 140, moundHeight: 2.6 },
};

/** Rounds to the nearest step and keeps the result inside the reglette. */
export function clampSeasonIntensity(step: number): SeasonIntensity {
  if (!Number.isFinite(step)) return DEFAULT_SEASON_INTENSITY;
  const clamped = Math.min(MAX_SEASON_INTENSITY, Math.max(MIN_SEASON_INTENSITY, Math.round(step)));
  return clamped as SeasonIntensity;
}

/**
 * Reads the stored step. Anything the reglette could not have written (an
 * empty value, a word, a number out of range) falls back to the step 3 snowfall
 * rather than to an arbitrary extreme.
 */
export function parseSeasonIntensity(value: string | null | undefined): SeasonIntensity {
  if (value == null || value.trim() === "") return DEFAULT_SEASON_INTENSITY;
  const step = Number(value);
  if (!Number.isFinite(step)) return DEFAULT_SEASON_INTENSITY;
  return clampSeasonIntensity(step);
}

export function seasonIntensityProfile(step: SeasonIntensity): SeasonIntensityProfile {
  return PROFILES[step];
}
