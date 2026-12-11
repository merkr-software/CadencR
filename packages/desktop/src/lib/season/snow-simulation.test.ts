import { describe, expect, it } from "vitest";
import {
  CALM_INTENSITY,
  MIN_SEASON_INTENSITY,
  seasonIntensityProfile,
  type SeasonIntensity,
} from "./season-intensity";
import { FLOOR_ID } from "./snow-mounds";
import { MAX_SNOW_FLAKES, SnowSimulation } from "./snow-simulation";
import type { SeasonSurfaceRect, SnowFlake, SnowFlakeKind, SnowMound } from "./snow-types";

function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSim(seed = 42, meltPerSecond?: number): SnowSimulation {
  return new SnowSimulation({ width: 400, height: 600, random: seededRandom(seed), meltPerSecond });
}

function stepSeconds(sim: SnowSimulation, seconds: number): void {
  const dt = 1 / 60;
  for (let i = 0; i < Math.round(seconds / dt); i++) sim.step(dt);
}

/** Steps the sim and returns every distinct particle of `kind` seen on the way. */
function observe(sim: SnowSimulation, seconds: number, kind: SnowFlakeKind): Set<SnowFlake> {
  const seen = new Set<SnowFlake>();
  const dt = 1 / 60;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    sim.step(dt);
    for (const flake of sim.getFlakes()) if (flake.kind === kind) seen.add(flake);
  }
  return seen;
}

function moundTotal(sim: SnowSimulation, surfaceId?: string): number {
  let total = 0;
  for (const mound of sim.getMounds()) {
    if (surfaceId != null && mound.rect.id !== surfaceId) continue;
    for (const h of mound.heights) total += h;
  }
  return total;
}

function moundById(sim: SnowSimulation, surfaceId: string): SnowMound | undefined {
  return sim.getMounds().find((m) => m.rect.id === surfaceId);
}

describe("SnowSimulation", () => {
  it("accumulates snow on a surface placed in the fall path", () => {
    const sim = makeSim();
    sim.setSurfaces([{ id: "box", x: 100, y: 300, width: 200 }]);
    stepSeconds(sim, 12);
    expect(sim.getFlakes().length).toBeGreaterThan(0);
    expect(moundTotal(sim, "box")).toBeGreaterThan(0);
  });

  it("lands flakes on the viewport floor when no surface is present", () => {
    const sim = makeSim(7);
    sim.setSurfaces([]);
    stepSeconds(sim, 12);
    expect(moundTotal(sim, FLOOR_ID)).toBeGreaterThan(0);
  });

  it("replaces one scroller's surfaces without touching the others", () => {
    const sim = new SnowSimulation({ width: 400, height: 900, random: () => 0.1 });
    const upper: SeasonSurfaceRect = { id: "upper", x: 0, y: 100, width: 400, group: "list" };
    const lower: SeasonSurfaceRect = { id: "lower", x: 0, y: 500, width: 400, group: "composer" };
    sim.setSurfaces([upper, lower]);
    stepSeconds(sim, 20);
    expect(moundTotal(sim, "upper")).toBeGreaterThan(0);
    expect(moundTotal(sim, "lower")).toBeGreaterThan(0);

    // The list scrolled until its surface left the viewport: its drift goes with
    // it, while the composer, in another scroller, keeps its own.
    sim.setScrollerSurfaces("list", []);
    expect(sim.getMounds().some((mound) => mound.rect.id === "upper")).toBe(false);
    expect(moundTotal(sim, "lower")).toBeGreaterThan(0);
  });

  it("lands a clump that skips over a box in one long frame", () => {
    // A shaken pile throws its snow down as clumps at 380-580 px/s. At the 50 ms
    // frame cap a step covers ~25 px, more than the contact band around a box
    // top, so the top can fall between two sampled positions.
    // No melt and a pile thick enough to shed clumps: the test is about where
    // the clumps land, not how much snow a box holds.
    const sim = new SnowSimulation({
      width: 400,
      height: 900,
      random: () => 0.1,
      maxMoundHeight: 4,
      meltPerSecond: 0,
    });
    sim.setSurfaces([
      { id: "upper", x: 0, y: 100, width: 400 },
      { id: "lower", x: 0, y: 500, width: 400 },
    ]);
    stepSeconds(sim, 30);
    expect(moundTotal(sim, "upper")).toBeGreaterThan(0);
    sim.shake(1);
    for (let i = 0; i < 60; i++) sim.step(0.05);
    expect(moundTotal(sim, "lower")).toBeGreaterThan(0);
  });

  it("lands on the highest reachable surface before the floor", () => {
    // A constant RNG makes every stick roll succeed and keeps all flakes far
    // from the box's edges (wider than the viewport), so nothing can reach the
    // floor except by skipping the box.
    const sim = new SnowSimulation({ width: 400, height: 600, random: () => 0.1 });
    sim.setSurfaces([{ id: "box", x: -50, y: 200, width: 500 }]);
    stepSeconds(sim, 10);
    expect(moundTotal(sim, "box")).toBeGreaterThan(0);
    expect(moundTotal(sim, FLOOR_ID)).toBe(0);
  });

  it("only piles snow where flakes landed — no film along the whole edge", () => {
    const sim = makeSim(21);
    sim.setSurfaces([{ id: "box", x: 0, y: 300, width: 400 }]);
    stepSeconds(sim, 10);
    const mound = moundById(sim, "box");
    expect(mound).toBeDefined();
    const bare = mound!.heights.filter((h) => h === 0).length;
    expect(moundTotal(sim, "box")).toBeGreaterThan(0);
    expect(bare).toBeGreaterThan(mound!.heights.length / 2);
  });

  it("lets some sky flakes sail past a box so lower boxes still get snow", () => {
    const sim = makeSim(33);
    sim.setSurfaces([
      { id: "upper", x: -50, y: 150, width: 500 },
      { id: "lower", x: -50, y: 450, width: 500 },
    ]);
    stepSeconds(sim, 20);
    expect(moundTotal(sim, "upper")).toBeGreaterThan(0);
    expect(moundTotal(sim, "lower")).toBeGreaterThan(0);
    expect(sim.getFlakes().some((f) => f.y > 200 && f.y < 440)).toBe(true);
  });

  it("sheds an overloaded pile as a clump that lands on the box below", () => {
    const sim = makeSim(5);
    sim.setSurfaces([
      { id: "upper", x: 50, y: 300, width: 120 },
      { id: "lower", x: 50, y: 400, width: 120 },
    ]);
    stepSeconds(sim, 0.5);
    const upper = moundById(sim, "upper");
    expect(upper).toBeDefined();
    upper!.heights.fill(upper!.maxHeight * 0.9);
    const upperBefore = moundTotal(sim, "upper");

    const seen = { clump: 0, powder: 0 };
    for (let i = 0; i < 6 * 60; i++) {
      sim.step(1 / 60);
      for (const flake of sim.getFlakes()) {
        if (flake.kind === "clump") seen.clump += 1;
        if (flake.kind === "powder") seen.powder += 1;
      }
    }
    expect(seen.clump).toBeGreaterThan(0);
    expect(moundTotal(sim, "upper")).toBeLessThan(upperBefore);
    // Powder only exists when a clump hit something.
    expect(seen.powder).toBeGreaterThan(0);
  });

  it("clumps fall in front of their own box instead of re-landing on it", () => {
    const sim = makeSim(12);
    sim.setSurfaces([{ id: "ledge", x: 150, y: 200, width: 100 }]);
    stepSeconds(sim, 0.5);
    const ledge = moundById(sim, "ledge");
    expect(ledge).toBeDefined();
    ledge!.heights.fill(ledge!.maxHeight * 0.9);
    const clumps = [...observe(sim, 3, "clump")];
    expect(clumps.length).toBeGreaterThan(0);
    // Every clump left the ledge and ended up well below it.
    expect(clumps.every((clump) => clump.y > 200)).toBe(true);
  });

  it("hands a full drift's overflow down instead of swallowing it", () => {
    const sim = makeSim(8, 0);
    sim.setSurfaces([
      { id: "upper", x: 150, y: 300, width: 50 },
      { id: "lower", x: 150, y: 360, width: 50 },
    ]);
    const upper = moundById(sim, "upper");
    expect(upper).toBeDefined();
    upper!.heights.fill(upper!.maxHeight * 2);
    stepSeconds(sim, 20);
    expect(moundTotal(sim, "lower")).toBeGreaterThan(0);
  });

  it("keeps a drift a light dusting instead of piling up forever", () => {
    const sim = new SnowSimulation({ width: 1210, height: 1400, random: seededRandom(9) });
    sim.setSurfaces([{ id: "wide", x: 273, y: 310, width: 951 }]);
    stepSeconds(sim, 300);
    const wide = moundById(sim, "wide");
    expect(wide).toBeDefined();
    const mean = wide!.heights.reduce((sum, h) => sum + h, 0) / wide!.heights.length;
    const covered = wide!.heights.filter((h) => h > 0.5).length;
    expect(mean).toBeGreaterThan(0);
    expect(mean).toBeLessThan(wide!.maxHeight * 0.25);
    expect(covered).toBeLessThan(wide!.heights.length * 0.6);
    for (const h of wide!.heights) expect(h).toBeLessThanOrEqual(wide!.maxHeight + 1e-9);
  });

  it("melts a pile no flake reaches any more", () => {
    const sim = makeSim(8);
    // Off to the right of the 400 px sky: nothing falls on it.
    sim.setSurfaces([{ id: "aside", x: 1000, y: 300, width: 120 }]);
    stepSeconds(sim, 0.1);
    moundById(sim, "aside")!.heights.fill(1);
    stepSeconds(sim, 20);
    expect(moundTotal(sim, "aside")).toBeLessThan(moundById(sim, "aside")!.heights.length * 0.7);
    stepSeconds(sim, 40);
    expect(moundTotal(sim, "aside")).toBe(0);
  });

  it("sheds fewer flakes than a blizzard: a sparse sky", () => {
    const sim = new SnowSimulation({ width: 1500, height: 1000, random: seededRandom(3) });
    stepSeconds(sim, 30);
    const flakes = sim.getFlakes().filter((flake) => flake.kind === "flake").length;
    expect(flakes).toBeGreaterThan(8);
    expect(flakes).toBeLessThanOrEqual(25);
  });

  it("lets flakes pass through an inert surface instead of landing on it", () => {
    const sim = makeSim(14, 0);
    sim.setSurfaces([{ id: "away", x: -50, y: 200, width: 500, inert: true }]);
    stepSeconds(sim, 20);
    expect(moundById(sim, "away")).toBeUndefined();
    expect(moundTotal(sim, FLOOR_ID)).toBeGreaterThan(0);
  });

  it("slides the snow off a surface that loses focus, onto the box below", () => {
    const sim = makeSim(6);
    const upper = { id: "upper", x: 50, y: 300, width: 200 };
    const lower = { id: "lower", x: 50, y: 400, width: 200 };
    sim.setSurfaces([upper, lower]);
    stepSeconds(sim, 0.5);
    const pile = moundById(sim, "upper");
    expect(pile).toBeDefined();
    pile!.heights.fill(pile!.maxHeight * 0.5);

    // Focus moves to another conversation: the pile must tumble down, not pop.
    sim.setSurfaces([{ ...upper, inert: true }, lower]);
    expect(moundTotal(sim, "upper")).toBeGreaterThan(0);
    let sawClump = false;
    let sawImpact = false;
    for (let i = 0; i < 6 * 60; i++) {
      sim.step(1 / 60);
      for (const flake of sim.getFlakes()) {
        if (flake.kind === "clump") sawClump = true;
        if (flake.kind === "powder") sawImpact = true;
      }
    }
    expect(sawClump).toBe(true);
    // Powder only exists when a clump hit the box below.
    expect(sawImpact).toBe(true);
    expect(moundById(sim, "upper")).toBeUndefined();
  });

  it("never adds sky snow to a pile that is draining after a focus change", () => {
    // A constant RNG makes every stick roll succeed, so a flake that reaches the
    // draining pile would certainly land on it — unless the pile is skipped.
    const sim = new SnowSimulation({ width: 400, height: 220, random: () => 0.1 });
    const row = { id: "row", x: -50, y: 120, width: 500 };
    sim.setSurfaces([row]);
    stepSeconds(sim, 4);
    const pile = moundById(sim, "row");
    expect(pile).toBeDefined();
    pile!.heights.fill(pile!.maxHeight * 0.5);

    sim.setSurfaces([{ ...row, inert: true }]);
    let previous = moundTotal(sim, "row");
    let frames = 0;
    for (; frames < 3 * 60 && moundById(sim, "row"); frames++) {
      sim.step(1 / 60);
      const now = moundTotal(sim, "row");
      expect(now).toBeLessThanOrEqual(previous + 1e-9);
      previous = now;
    }
    // The sky really was streaming onto it the whole time the pile drained.
    expect(frames).toBeGreaterThan(30);
  });

  it("holds snow again once the surface regains focus", () => {
    const sim = makeSim(19);
    const row = { id: "row", x: -50, y: 300, width: 500 };
    sim.setSurfaces([{ ...row, inert: true }]);
    stepSeconds(sim, 6);
    expect(moundById(sim, "row")).toBeUndefined();

    sim.setSurfaces([row]);
    stepSeconds(sim, 8);
    expect(moundTotal(sim, "row")).toBeGreaterThan(0);
  });

  it("shake lifts mounds into airborne flakes which then settle back", () => {
    const sim = makeSim(11);
    sim.setSurfaces([
      { id: "box-a", x: 0, y: 200, width: 200 },
      { id: "box-b", x: 200, y: 400, width: 200 },
    ]);
    stepSeconds(sim, 12);
    expect(moundTotal(sim)).toBeGreaterThan(0);

    sim.shake(1);
    expect(sim.isShaking).toBe(true);
    expect(moundTotal(sim)).toBe(0);
    expect(sim.getFlakes().length).toBeGreaterThan(0);

    stepSeconds(sim, 5);
    expect(sim.isShaking).toBe(false);
    expect(moundTotal(sim)).toBeGreaterThan(0);
  });

  it("nudge shifts loose flakes against the window displacement", () => {
    const sim = makeSim(4);
    sim.setSurfaces([]);
    stepSeconds(sim, 2);
    const flake = sim.getFlakes()[0];
    expect(flake).toBeDefined();
    const { x, y } = flake;
    sim.nudge(10, -20);
    expect(flake.x).toBeLessThan(x);
    expect(flake.y).toBeGreaterThan(y);
  });

  it("drops surfaces that disappeared from the DOM", () => {
    const sim = makeSim(3);
    sim.setSurfaces([{ id: "box", x: 0, y: 300, width: 400 }]);
    stepSeconds(sim, 2);
    expect(moundById(sim, "box")).toBeDefined();
    sim.setSurfaces([]);
    expect(moundById(sim, "box")).toBeUndefined();
    expect(moundById(sim, FLOOR_ID)).toBeDefined();
  });

  it("keeps the floor anchored on resize", () => {
    const sim = makeSim(13);
    sim.resize(800, 500);
    const floor = moundById(sim, FLOOR_ID);
    expect(floor?.rect.y).toBe(500);
    expect(floor?.rect.width).toBe(800);
  });

  it("keeps flakes falling long after the first drifts have formed", () => {
    const sim = new SnowSimulation({ width: 1210, height: 1400, random: seededRandom(2) });
    sim.setSurfaces([
      { id: "tabs", x: 265, y: 69, width: 571 },
      { id: "bubble", x: 1172, y: 152, width: 46 },
      { id: "error", x: 279, y: 310, width: 939 },
      { id: "prompt", x: 275, y: 1300, width: 950 },
    ]);
    stepSeconds(sim, 90);
    // Past the first minute the sky must still be populated below the wide
    // error box — the snow can't have died out on the boxes above it.
    const belowBoxes = sim.getFlakes().filter((f) => f.x > 300 && f.y > 400 && f.y < 1290);
    expect(sim.getFlakes().length).toBeGreaterThan(12);
    expect(belowBoxes.length).toBeGreaterThan(0);
  });
});

describe("SnowSimulation scroll disturbance", () => {
  it("shakes the snow off only the surfaces of the scroller that was moved", () => {
    const sim = makeSim(31);
    sim.setSurfaces([
      { id: "in-scroller", x: 0, y: 300, width: 400, group: "scroller-1" },
      { id: "other-scroller", x: 0, y: 450, width: 400, group: "scroller-2" },
      { id: "fixed", x: 0, y: 200, width: 400 },
    ]);
    stepSeconds(sim, 0.2);
    for (const id of ["in-scroller", "other-scroller", "fixed"])
      moundById(sim, id)!.heights.fill(3);
    const flakesBefore = sim.getFlakes().length;

    sim.disturbGroup("scroller-1", 0.5, 1, 0.3);

    expect(moundTotal(sim, "in-scroller")).toBe(0);
    expect(moundTotal(sim, "other-scroller")).toBeGreaterThan(0);
    expect(moundTotal(sim, "fixed")).toBeGreaterThan(0);
    expect(sim.getFlakes().length).toBeGreaterThan(flakesBefore);
  });

  it("lifts only the requested share of the snow", () => {
    const sim = makeSim(32);
    sim.setSurfaces([{ id: "row", x: 0, y: 300, width: 400, group: "g" }]);
    stepSeconds(sim, 0.2);
    moundById(sim, "row")!.heights.fill(4);
    const before = moundTotal(sim, "row");

    sim.disturbGroup("g", 0.4, 0.5, 0.3);

    expect(moundTotal(sim, "row")).toBeCloseTo(before * 0.5, 5);
  });

  it("keeps the scroller shut to new snow while it moves, then opens it again", () => {
    // A constant RNG makes every stick roll succeed, so snow streaming onto the
    // row would certainly land on it — unless the row is shut.
    const sim = new SnowSimulation({ width: 400, height: 400, random: () => 0.1 });
    sim.setSurfaces([{ id: "row", x: -50, y: 200, width: 500, group: "g" }]);
    stepSeconds(sim, 8);
    expect(moundTotal(sim, "row")).toBeGreaterThan(0);

    sim.disturbGroup("g", 0.5, 1, 0.3);
    expect(moundTotal(sim, "row")).toBe(0);
    for (let i = 0; i < 40; i++) {
      sim.disturbGroup("g", 0.5, 1, 0.3);
      sim.step(1 / 60);
      expect(moundTotal(sim, "row")).toBe(0);
    }

    stepSeconds(sim, 6);
    expect(moundTotal(sim, "row")).toBeGreaterThan(0);
  });

  it("shakes once per burst, then again after the scrolling stopped", () => {
    const sim = makeSim(33);
    sim.setSurfaces([{ id: "row", x: 0, y: 300, width: 400, group: "g" }]);
    stepSeconds(sim, 0.2);
    const row = moundById(sim, "row")!;
    row.heights.fill(2);
    sim.disturbGroup("g", 0.5, 1, 0.3);
    expect(moundTotal(sim, "row")).toBe(0);

    // Snow that somehow sits on it mid-burst is not thrown off a second time.
    row.heights.fill(2);
    const mid = moundTotal(sim, "row");
    sim.disturbGroup("g", 0.5, 1, 0.3);
    expect(moundTotal(sim, "row")).toBe(mid);

    stepSeconds(sim, 0.5);
    moundById(sim, "row")!.heights.fill(2);
    sim.disturbGroup("g", 0.5, 1, 0.3);
    expect(moundTotal(sim, "row")).toBe(0);
  });
});

describe("SnowSimulation intensity", () => {
  it("holds a handful of flakes at the lightest step and a whiteout at the heaviest", () => {
    const inTheAir = (step: SeasonIntensity) => {
      const sim = makeSim(5);
      sim.setIntensity(seasonIntensityProfile(step));
      stepSeconds(sim, 6);
      return sim.getFlakes().length;
    };
    const calm = inTheAir(3);
    expect(inTheAir(MIN_SEASON_INTENSITY)).toBeLessThan(calm);
    expect(inTheAir(5)).toBeGreaterThan(calm * 5);
  });

  it("fills a full window with a whiteout at the top step", () => {
    const sim = new SnowSimulation({ width: 1200, height: 1400, random: seededRandom(7) });
    sim.setIntensity(seasonIntensityProfile(5));
    stepSeconds(sim, 15);
    // Ten times the calm sky, which is what makes the last step read as weather
    // rather than a slider nudge.
    expect(sim.getFlakes().length).toBeGreaterThan(600);
    expect(sim.getFlakes().length).toBeLessThanOrEqual(MAX_SNOW_FLAKES);
  });

  it("drifts the falling snow sideways once the wind picks up", () => {
    // A constant RNG and no sway leave a flake's own horizontal velocity at
    // zero, so the wind is the only thing that can move it along x.
    const sim = new SnowSimulation({ width: 400, height: 5000, random: () => 0.5 });
    sim.setIntensity({ ...CALM_INTENSITY, fallSpeed: 0, sway: 0, wind: 120 });
    stepSeconds(sim, 0.5);
    const flake = sim.getFlakes()[0]!;
    const from = flake.x;
    stepSeconds(sim, 0.5);
    expect(flake.x - from).toBeCloseTo(60, 0);
  });

  it("lets a drift pile deeper on the same box when the storm grows", () => {
    const sim = makeSim();
    sim.setSurfaces([{ id: "box", x: 0, y: 300, width: 400 }]);
    const calm = moundById(sim, "box")!.maxHeight;
    sim.setIntensity({ ...CALM_INTENSITY, moundHeight: 3 });
    expect(moundById(sim, "box")!.maxHeight).toBeGreaterThan(calm);
  });

  it("retunes the running storm without dropping the snow already in the air", () => {
    const sim = makeSim(11);
    stepSeconds(sim, 2);
    // A copy: `getFlakes()` hands back the live array, so comparing against it
    // would pass even if the retune cleared the sky in place.
    const inTheAir = [...sim.getFlakes()];
    expect(inTheAir.length).toBeGreaterThan(0);
    sim.setIntensity(seasonIntensityProfile(5));
    expect(sim.getFlakes()).toEqual(inTheAir);
  });

  it("speeds up the flakes already falling when the step climbs", () => {
    // A constant RNG gives every sky flake the same base speed, so the only
    // thing that can change its terminal velocity is the live profile.
    const sim = new SnowSimulation({ width: 400, height: 900, random: () => 0.5 });
    sim.setIntensity(seasonIntensityProfile(3));
    stepSeconds(sim, 3);
    const flake = sim.getFlakes().find((candidate) => candidate.kind === "flake");
    expect(flake).toBeDefined();
    const calm = Math.abs(flake!.vy);
    expect(calm).toBeGreaterThan(0);

    sim.setIntensity(seasonIntensityProfile(5));
    stepSeconds(sim, 2);

    expect(Math.abs(flake!.vy)).toBeGreaterThan(calm * 1.4);
  });

  it("does not refill the sky for a shake confined to one zone", () => {
    const sim = makeSim(11);
    sim.setSurfaces([{ id: "row", x: 0, y: 300, width: 400, group: "g" }]);
    stepSeconds(sim, 1);

    sim.shakeZone({ x: 0, y: 0, width: 400, height: 400 }, 1);
    expect(sim.isShaking).toBe(false);

    sim.shake(1);
    expect(sim.isShaking).toBe(true);
  });
});

describe("SnowSimulation zone shakes", () => {
  it("throws only the drifts standing inside the zone", () => {
    const sim = makeSim(11);
    sim.setSurfaces([
      { id: "pane-top", x: 0, y: 200, width: 400 },
      { id: "pane-bottom", x: 0, y: 500, width: 400 },
    ]);
    stepSeconds(sim, 12);
    expect(moundTotal(sim, "pane-top")).toBeGreaterThan(0);
    expect(moundTotal(sim, "pane-bottom")).toBeGreaterThan(0);

    sim.shakeZone({ x: 0, y: 0, width: 400, height: 300 }, 1);

    expect(moundTotal(sim, "pane-top")).toBe(0);
    expect(moundTotal(sim, "pane-bottom")).toBeGreaterThan(0);
    expect(moundTotal(sim, FLOOR_ID)).toBeGreaterThan(0);
  });

  it("leaves the flakes outside the zone falling untouched", () => {
    // A constant RNG keeps every flake on the same column and the same speed, so
    // after 8 s they are spread from the top of the window to well past its
    // middle and the boundary decides which ones are marked.
    const sim = new SnowSimulation({ width: 400, height: 900, random: () => 0.5 });
    stepSeconds(sim, 8);
    const flakes = sim.getFlakes();
    expect(flakes.filter((flake) => flake.y <= 450).length).toBeGreaterThan(0);
    expect(flakes.filter((flake) => flake.y > 450).length).toBeGreaterThan(0);

    sim.shakeZone({ x: 0, y: 0, width: 400, height: 450 }, 1);

    for (const flake of flakes) expect(flake.swirl > 0).toBe(flake.y <= 450);
  });

  it("shakes the whole window when no zone is given", () => {
    const sim = makeSim(11);
    sim.setSurfaces([
      { id: "pane-top", x: 0, y: 200, width: 400 },
      { id: "pane-bottom", x: 0, y: 500, width: 400 },
    ]);
    stepSeconds(sim, 12);

    sim.shakeZone(null, 1);

    expect(moundTotal(sim)).toBe(0);
  });
});
