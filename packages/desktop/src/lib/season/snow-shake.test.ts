import { describe, expect, it } from "vitest";
import { createMound } from "./snow-mounds";
import {
  clampShakeStrength,
  clipZone,
  liftDrift,
  shakeSwirlSeconds,
  throwLooseFlakes,
  zoneHoldsMound,
  zoneHoldsPoint,
} from "./snow-shake";
import type { SnowFlake, SnowFlakeSeed } from "./snow-types";

const ZONE = { x: 100, y: 200, width: 300, height: 200 };

function makeFlake(x: number, y: number): SnowFlake {
  return {
    kind: "flake",
    x,
    y,
    vx: 0,
    vy: 0,
    radius: 2,
    fallSpeed: 80,
    swayPhase: 0,
    swaySpeed: 1,
    swayAmp: 0,
    alpha: 1,
    stick: 0.5,
    passedY: Number.NEGATIVE_INFINITY,
    life: Number.POSITIVE_INFINITY,
    swirl: 0,
  };
}

function makeMound(width = 60) {
  return createMound({ id: "box", x: 0, y: 300, width }, 6, 3);
}

describe("clampShakeStrength", () => {
  it("keeps a shake inside the range the physics can read", () => {
    expect(clampShakeStrength(0)).toBe(0.15);
    expect(clampShakeStrength(0.5)).toBe(0.5);
    expect(clampShakeStrength(4)).toBe(1);
  });
});

describe("shakeSwirlSeconds", () => {
  it("swirls longer the harder the shake", () => {
    expect(shakeSwirlSeconds(0.15)).toBeCloseTo(0.865, 5);
    expect(shakeSwirlSeconds(1)).toBeCloseTo(1.8, 5);
  });
});

describe("zoneHoldsMound", () => {
  it("takes a drift standing inside the zone", () => {
    expect(zoneHoldsMound(ZONE, { id: "a", x: 150, y: 300, width: 100 })).toBe(true);
  });

  it("leaves a drift above, below or beside the zone alone", () => {
    expect(zoneHoldsMound(ZONE, { id: "a", x: 150, y: 150, width: 100 })).toBe(false);
    expect(zoneHoldsMound(ZONE, { id: "a", x: 150, y: 500, width: 100 })).toBe(false);
    expect(zoneHoldsMound(ZONE, { id: "a", x: 500, y: 300, width: 100 })).toBe(false);
  });

  it("takes a drift that only overlaps the zone's edge", () => {
    expect(zoneHoldsMound(ZONE, { id: "a", x: 0, y: 200, width: 100 })).toBe(true);
    expect(zoneHoldsMound(ZONE, { id: "a", x: 400, y: 400, width: 100 })).toBe(true);
  });
});

describe("zoneHoldsPoint", () => {
  it("takes the points inside, edges included", () => {
    expect(zoneHoldsPoint(ZONE, 250, 300)).toBe(true);
    expect(zoneHoldsPoint(ZONE, 100, 200)).toBe(true);
    expect(zoneHoldsPoint(ZONE, 400, 400)).toBe(true);
  });

  it("rejects the points outside", () => {
    expect(zoneHoldsPoint(ZONE, 99, 300)).toBe(false);
    expect(zoneHoldsPoint(ZONE, 250, 401)).toBe(false);
  });
});

describe("clipZone", () => {
  it("keeps the part both boxes show", () => {
    expect(
      clipZone({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 50, width: 100, height: 100 }),
    ).toEqual({ x: 50, y: 50, width: 50, height: 50 });
  });

  it("leaves a zone that fits inside its clip untouched", () => {
    const zone = { x: 10, y: 10, width: 20, height: 20 };
    expect(clipZone(zone, { x: 0, y: 0, width: 100, height: 100 })).toEqual(zone);
  });

  it("reports nothing visible once the boxes stop overlapping", () => {
    expect(
      clipZone({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 5, height: 5 }),
    ).toBeNull();
    // A shared edge is no area at all.
    expect(
      clipZone({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }),
    ).toBeNull();
  });
});

describe("throwLooseFlakes", () => {
  it("throws only the flakes the zone holds", () => {
    const inside = makeFlake(200, 300);
    const outside = makeFlake(200, 700);

    throwLooseFlakes([inside, outside], ZONE, 1.2, 1, () => 1);

    expect(inside.swirl).toBe(1.2);
    expect(outside.swirl).toBe(0);
  });

  it("throws every flake when no zone is given, which is a window drag", () => {
    const flakes = [makeFlake(10, 10), makeFlake(900, 900)];

    throwLooseFlakes(flakes, null, 0.8, 0.5, () => 0.25);

    for (const flake of flakes) expect(flake.swirl).toBe(0.8);
  });

  it("keeps the longest swirl of two shakes landing together", () => {
    const flake = makeFlake(200, 300);
    flake.swirl = 1.5;

    throwLooseFlakes([flake], ZONE, 0.9, 1, () => 0.5);

    expect(flake.swirl).toBe(1.5);
  });
});

describe("liftDrift", () => {
  it("empties the drift and throws its snow as swirling flakes", () => {
    const mound = makeMound();
    mound.heights.fill(3);
    const seeds: SnowFlakeSeed[] = [];

    liftDrift(
      mound,
      1,
      1,
      1.4,
      (seed) => seeds.push(seed),
      () => 0.5,
    );

    expect(mound.heights.every((height) => height === 0)).toBe(true);
    expect(seeds.length).toBeGreaterThan(0);
    expect(seeds.every((seed) => seed.swirl === 1.4)).toBe(true);
  });

  it("leaves the share it was not asked to lift", () => {
    const mound = makeMound();
    mound.heights.fill(4);

    liftDrift(
      mound,
      0.5,
      0.5,
      1,
      () => undefined,
      () => 0.5,
    );

    expect(mound.heights.every((height) => height === 2)).toBe(true);
  });

  it("throws nothing from a bare box", () => {
    const seeds: SnowFlakeSeed[] = [];

    liftDrift(
      makeMound(),
      1,
      1,
      1,
      (seed) => seeds.push(seed),
      () => 0.5,
    );

    expect(seeds).toHaveLength(0);
  });
});
