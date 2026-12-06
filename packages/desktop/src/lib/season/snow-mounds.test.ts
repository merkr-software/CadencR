import { describe, expect, it } from "vitest";
import {
  FLOOR_ID,
  addSnow,
  capAt,
  clumpMass,
  clumpRadius,
  createMound,
  loadExcess,
  maxHeightFor,
  meltMound,
  relaxMound,
  takeSnow,
} from "./snow-mounds";
import type { SnowMound } from "./snow-types";

function makeMound(width = 300): SnowMound {
  return createMound({ id: "box", x: 0, y: 100, width }, 6, 10);
}

function total(mound: SnowMound): number {
  return mound.heights.reduce((sum, h) => sum + h, 0);
}

describe("capAt", () => {
  it("tapers toward both ends of a box", () => {
    const mound = makeMound();
    const caps = mound.heights.map((_, c) => capAt(mound, c));
    const peak = Math.max(...caps);
    expect(caps[0]).toBeLessThan(peak * 0.5);
    expect(caps[caps.length - 1]).toBeLessThan(peak * 0.5);
  });

  it("never exceeds the drift's ceiling", () => {
    const mound = makeMound(900);
    for (let c = 0; c < mound.heights.length; c++) {
      expect(capAt(mound, c)).toBeLessThanOrEqual(mound.maxHeight + 1e-9);
    }
  });

  it("varies along a wide box so a loaded drift is not a flat slab", () => {
    const mound = makeMound(900);
    const caps = mound.heights.slice(10, -10).map((_, i) => capAt(mound, i + 10));
    expect(Math.max(...caps) - Math.min(...caps)).toBeGreaterThan(1);
  });

  it("keeps a usable cap on a chip only a few columns wide", () => {
    const chip = makeMound(20);
    expect(Math.max(...chip.heights.map((_, c) => capAt(chip, c)))).toBeGreaterThan(1);
  });
});

describe("maxHeightFor", () => {
  it("scales with the box width, within the global ceiling", () => {
    const rect = (width: number) => ({ id: "box", x: 0, y: 0, width });
    expect(maxHeightFor(rect(10), 10)).toBe(2);
    expect(maxHeightFor(rect(50), 10)).toBeCloseTo(4);
    expect(maxHeightFor(rect(900), 10)).toBe(10);
  });

  it("keeps the window-bottom snow strip thin", () => {
    expect(maxHeightFor({ id: FLOOR_ID, x: 0, y: 0, width: 1200 }, 10)).toBe(2.5);
  });
});

describe("meltMound", () => {
  it("thins every column by the same amount, never below bare", () => {
    const mound = makeMound();
    mound.heights[3] = 2;
    mound.heights[4] = 0.1;
    meltMound(mound, 0.5);
    expect(mound.heights[3]).toBeCloseTo(1.5);
    expect(mound.heights[4]).toBe(0);
    expect(mound.heights[5]).toBe(0);
  });
});

describe("addSnow", () => {
  it("deposits at the landing column while it has room", () => {
    const mound = makeMound();
    expect(addSnow(mound, 20, 1.5)).toBe(0);
    expect(mound.heights[20]).toBeCloseTo(1.5);
    expect(total(mound)).toBeCloseTo(1.5);
  });

  it("rolls to a neighbouring column once the landing column is full", () => {
    const mound = makeMound();
    mound.heights[20] = capAt(mound, 20);
    expect(addSnow(mound, 20, 1)).toBe(0);
    const neighbours = mound.heights[19] + mound.heights[21];
    expect(neighbours).toBeGreaterThan(0);
  });

  it("returns what does not fit when the surrounding columns are all full", () => {
    const mound = makeMound();
    mound.heights.fill(99);
    expect(addSnow(mound, 20, 2)).toBe(2);
    expect(total(mound)).toBe(99 * mound.heights.length);
  });

  it("fills the landing column only up to its ceiling and rolls the rest on", () => {
    const mound = makeMound();
    const cap = capAt(mound, 20);
    expect(addSnow(mound, 20, cap + 1)).toBe(0);
    expect(mound.heights[20]).toBeCloseTo(cap);
    expect(total(mound)).toBeCloseTo(cap + 1);
  });

  it("hands back the surplus when only a few nearby columns have room", () => {
    const mound = makeMound();
    mound.heights.fill(99);
    mound.heights[20] = 0;
    const cap = capAt(mound, 20);
    expect(addSnow(mound, 20, cap + 3)).toBeCloseTo(3);
  });
});

describe("takeSnow", () => {
  it("scoops the same share from each column and returns the mass taken", () => {
    const mound = makeMound();
    mound.heights.fill(4, 15, 26);
    const before = total(mound);
    const taken = takeSnow(mound, 20, 6);
    expect(taken).toBeCloseTo(6);
    expect(total(mound)).toBeCloseTo(before - 6);
    // 7 columns around 20 shrink by the same factor; the rest stay untouched.
    expect(mound.heights[17]).toBeCloseTo(mound.heights[23]);
    expect(mound.heights[17]).toBeLessThan(4);
    expect(mound.heights[15]).toBe(4);
    expect(mound.heights[25]).toBe(4);
  });

  it("never takes more than a bounded share of what the columns hold", () => {
    const mound = makeMound();
    mound.heights.fill(1, 17, 24);
    const held = 7;
    expect(takeSnow(mound, 20, 100)).toBeLessThan(held);
  });

  it("takes nothing from bare columns", () => {
    const mound = makeMound();
    expect(takeSnow(mound, 20, 5)).toBe(0);
  });
});

describe("loadExcess", () => {
  it("is zero while the pile is comfortably thin", () => {
    const mound = makeMound();
    mound.heights.fill(0.5);
    expect(loadExcess(mound, 25)).toBe(0);
  });

  it("grows with the load and reaches one at the column ceiling", () => {
    const mound = makeMound();
    const col = 25;
    mound.heights.fill(capAt(mound, col) * 0.75);
    const half = loadExcess(mound, col);
    mound.heights.fill(capAt(mound, col));
    const full = loadExcess(mound, col);
    expect(half).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(half);
    expect(full).toBeCloseTo(1, 1);
  });
});

describe("clump mass", () => {
  it("round-trips between mass and radius", () => {
    expect(clumpRadius(clumpMass(4.2, 6), 6)).toBeCloseTo(4.2);
  });

  it("weighs more for a bigger clump", () => {
    expect(clumpMass(5, 6)).toBeGreaterThan(clumpMass(3, 6));
  });
});

describe("relaxMound", () => {
  it("slides snow downhill past the slope limit without losing any", () => {
    const mound = makeMound();
    mound.heights[10] = 9;
    const before = total(mound);
    relaxMound(mound, 4);
    expect(mound.heights[10]).toBeLessThan(9);
    expect(total(mound)).toBeCloseTo(before);
  });

  it("leaves a gentle slope alone", () => {
    const mound = makeMound();
    mound.heights[10] = 3;
    relaxMound(mound, 4);
    expect(mound.heights[10]).toBe(3);
  });
});
