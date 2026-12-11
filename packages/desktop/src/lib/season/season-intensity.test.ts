import { describe, expect, it } from "vitest";
import {
  CALM_INTENSITY,
  clampSeasonIntensity,
  DEFAULT_SEASON_INTENSITY,
  MAX_SEASON_INTENSITY,
  MIN_SEASON_INTENSITY,
  parseSeasonIntensity,
  SEASON_INTENSITY_STEPS,
  seasonIntensityProfile,
  type SeasonIntensity,
} from "./season-intensity";

/** Every step with the one above it, so the scale can be checked for monotonicity. */
const ADJACENT_STEPS: readonly (readonly [SeasonIntensity, SeasonIntensity])[] = [
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
];

describe("parseSeasonIntensity", () => {
  it("reads back every step the reglette can write", () => {
    for (const step of SEASON_INTENSITY_STEPS) {
      expect(parseSeasonIntensity(String(step))).toBe(step);
    }
  });

  it("falls back to the calm snowfall for anything it could not have written", () => {
    expect(parseSeasonIntensity(null)).toBe(DEFAULT_SEASON_INTENSITY);
    expect(parseSeasonIntensity(undefined)).toBe(DEFAULT_SEASON_INTENSITY);
    expect(parseSeasonIntensity("")).toBe(DEFAULT_SEASON_INTENSITY);
    expect(parseSeasonIntensity("  ")).toBe(DEFAULT_SEASON_INTENSITY);
    expect(parseSeasonIntensity("blizzard")).toBe(DEFAULT_SEASON_INTENSITY);
    expect(parseSeasonIntensity("NaN")).toBe(DEFAULT_SEASON_INTENSITY);
  });

  it("keeps an out-of-range step inside the reglette", () => {
    expect(parseSeasonIntensity("0")).toBe(MIN_SEASON_INTENSITY);
    expect(parseSeasonIntensity("-4")).toBe(MIN_SEASON_INTENSITY);
    expect(parseSeasonIntensity("9")).toBe(MAX_SEASON_INTENSITY);
    expect(parseSeasonIntensity("2.6")).toBe(3);
  });
});

describe("clampSeasonIntensity", () => {
  it("rounds to a step that exists", () => {
    expect(clampSeasonIntensity(4.4)).toBe(4);
    expect(clampSeasonIntensity(4.5)).toBe(5);
    expect(clampSeasonIntensity(0)).toBe(MIN_SEASON_INTENSITY);
    expect(clampSeasonIntensity(12)).toBe(MAX_SEASON_INTENSITY);
    expect(clampSeasonIntensity(Number.NaN)).toBe(DEFAULT_SEASON_INTENSITY);
  });
});

describe("seasonIntensityProfile", () => {
  it("draws exactly the snowfall season mode had before the reglette", () => {
    expect(seasonIntensityProfile(DEFAULT_SEASON_INTENSITY)).toEqual(CALM_INTENSITY);
  });

  it("never lightens a dimension as the reglette goes up", () => {
    for (const [lighter, heavier] of ADJACENT_STEPS) {
      const low = seasonIntensityProfile(lighter);
      const high = seasonIntensityProfile(heavier);
      expect(high).not.toEqual(low);
      for (const key of ["density", "fallSpeed", "sway", "wind", "moundHeight"] as const) {
        expect(high[key]).toBeGreaterThanOrEqual(low[key]);
      }
    }
  });

  it("goes from a handful of flakes to a wind-driven whiteout", () => {
    const flurry = seasonIntensityProfile(MIN_SEASON_INTENSITY);
    const storm = seasonIntensityProfile(4);
    const blizzard = seasonIntensityProfile(MAX_SEASON_INTENSITY);
    expect(flurry.density).toBeLessThan(0.5);
    expect(flurry.wind).toBe(0);
    expect(blizzard.density).toBeGreaterThan(20);
    expect(blizzard.wind).toBeGreaterThan(50);
    // The last step leaves the scale behind on purpose: a blizzard is not one
    // more storm, it is a whiteout.
    expect(blizzard.density).toBeGreaterThan(storm.density * 5);
  });
});
