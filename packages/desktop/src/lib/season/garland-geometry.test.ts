import { describe, expect, it } from "vitest";
import {
  buildNeedles,
  curvePath,
  curvePoint,
  evenHooks,
  mulberry32,
  placeBulbs,
  placeOrnaments,
  sampleCurves,
  swagThrough,
} from "./garland-geometry";

const HOOKS = evenHooks(1000, 340, 120, 6);
const CURVES = swagThrough(HOOKS, () => 8);
const SAMPLES = sampleCurves(CURVES, 2.4);

describe("mulberry32", () => {
  it("repeats for the same seed and stays within [0, 1)", () => {
    const a = mulberry32(5);
    const b = mulberry32(5);
    const first = Array.from({ length: 30 }, () => a());
    expect(Array.from({ length: 30 }, () => b())).toEqual(first);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("gives a different sequence for another seed", () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });
});

describe("evenHooks", () => {
  it("starts left of the window and runs past its right edge", () => {
    expect(HOOKS[0].x).toBe(-120);
    expect(HOOKS[HOOKS.length - 1].x).toBeGreaterThanOrEqual(1000);
    expect(HOOKS.every((hook) => hook.y === 6)).toBe(true);
  });

  it("spaces the hooks evenly", () => {
    for (let i = 1; i < HOOKS.length; i++) expect(HOOKS[i].x - HOOKS[i - 1].x).toBe(340);
  });

  it("can start inside the window with a negative phase", () => {
    expect(evenHooks(1000, 340, -14, 6)[0].x).toBe(14);
  });

  it("always has at least one swag, even for a tiny window", () => {
    expect(evenHooks(10, 340, 120, 6).length).toBeGreaterThanOrEqual(2);
  });
});

describe("swagThrough", () => {
  it("hangs one piece between each pair of hooks, joined end to end", () => {
    expect(CURVES).toHaveLength(HOOKS.length - 1);
    for (let i = 1; i < CURVES.length; i++) expect(CURVES[i].from).toEqual(CURVES[i - 1].to);
  });

  it("sags below the chord by the requested depth", () => {
    for (const curve of CURVES) expect(curvePoint(curve, 0.5).y).toBeCloseTo(6 + 8, 5);
  });

  it("takes the sag per piece", () => {
    const curves = swagThrough(HOOKS, (i) => (i === 0 ? 4 : 12));
    expect(curvePoint(curves[0], 0.5).y).toBeCloseTo(10, 5);
    expect(curvePoint(curves[1], 0.5).y).toBeCloseTo(18, 5);
  });

  it("works between hooks at different heights", () => {
    const [curve] = swagThrough(
      [
        { x: 0, y: 6 },
        { x: 100, y: 20 },
      ],
      () => 10,
    );
    expect(curvePoint(curve, 0).y).toBe(6);
    expect(curvePoint(curve, 1).y).toBe(20);
    expect(curvePoint(curve, 0.5).y).toBeCloseTo(13 + 10, 5);
  });
});

describe("curvePath", () => {
  it("is empty without curves", () => {
    expect(curvePath([])).toBe("");
  });

  it("starts at the first hook and chains one quadratic piece per swag", () => {
    const d = curvePath(CURVES);
    expect(d.startsWith("M-120 6")).toBe(true);
    expect(d.match(/Q/g)).toHaveLength(CURVES.length);
  });
});

describe("sampleCurves", () => {
  it("spaces samples about `step` px apart along each swag", () => {
    for (let i = 1; i < SAMPLES.length; i++) {
      if (SAMPLES[i].curve !== SAMPLES[i - 1].curve) continue;
      const gap = Math.hypot(SAMPLES[i].x - SAMPLES[i - 1].x, SAMPLES[i].y - SAMPLES[i - 1].y);
      expect(gap).toBeGreaterThan(2.1);
      expect(gap).toBeLessThan(2.5);
    }
  });

  it("gives unit tangents that follow the swag downward then upward", () => {
    for (const sample of SAMPLES) expect(Math.hypot(sample.tx, sample.ty)).toBeCloseTo(1, 5);
    const first = SAMPLES.find((s) => s.curve === 0)!;
    const last = [...SAMPLES].reverse().find((s) => s.curve === 0)!;
    expect(first.ty).toBeGreaterThan(0);
    expect(last.ty).toBeLessThan(0);
  });

  it("tracks the distance travelled, never going backwards", () => {
    for (let i = 1; i < SAMPLES.length; i++) {
      expect(SAMPLES[i].distance).toBeGreaterThan(SAMPLES[i - 1].distance);
    }
  });
});

describe("buildNeedles", () => {
  it("gives every sample four needles, spread over three shades", () => {
    const needles = buildNeedles(SAMPLES, 1);
    const total = [needles.dark, needles.mid, needles.light].reduce(
      (n, path) => n + (path.match(/M/g) ?? []).length,
      0,
    );
    expect(total).toBe(SAMPLES.length * 4);
    for (const path of [needles.dark, needles.mid, needles.light]) {
      expect(path.startsWith("M")).toBe(true);
    }
  });

  it("is the same for the same seed and different for another", () => {
    expect(buildNeedles(SAMPLES, 1)).toEqual(buildNeedles(SAMPLES, 1));
    expect(buildNeedles(SAMPLES, 1)).not.toEqual(buildNeedles(SAMPLES, 2));
  });

  it("does not reshuffle the first swags when the garland grows", () => {
    const grown = sampleCurves(
      swagThrough(evenHooks(2000, 340, 120, 6), () => 8),
      2.4,
    );
    const firstOnly = buildNeedles(
      SAMPLES.filter((s) => s.curve === 0),
      7,
    );
    expect(buildNeedles(grown, 7).dark.startsWith(firstOnly.dark)).toBe(true);
  });
});

describe("placeOrnaments", () => {
  const ornaments = placeOrnaments(SAMPLES, HOOKS, 4, 3);

  it("mixes baubles and berries", () => {
    expect(ornaments.some((o) => o.kind === "bauble")).toBe(true);
    expect(ornaments.some((o) => o.kind === "berries")).toBe(true);
  });

  it("never sits on top of a bow", () => {
    for (const ornament of ornaments) {
      for (const hook of HOOKS) expect(Math.abs(ornament.x - hook.x)).toBeGreaterThanOrEqual(20);
    }
  });

  it("uses valid bauble colours and a sensible size", () => {
    for (const bauble of ornaments.filter((o) => o.kind === "bauble")) {
      expect(bauble.colorIndex).toBeGreaterThanOrEqual(0);
      expect(bauble.colorIndex).toBeLessThan(4);
      expect(bauble.r).toBeGreaterThan(3);
      expect(bauble.r).toBeLessThan(4.6);
    }
  });

  it("is deterministic", () => {
    expect(placeOrnaments(SAMPLES, HOOKS, 4, 3)).toEqual(ornaments);
  });
});

describe("placeBulbs", () => {
  const bulbs = placeBulbs(SAMPLES, HOOKS, 25, 6, 9);

  it("hangs about one bulb per `spacing` px of wire", () => {
    const length = SAMPLES[SAMPLES.length - 1].distance;
    expect(bulbs.length).toBeGreaterThan((length / 25) * 0.7);
    expect(bulbs.length).toBeLessThan((length / 25) * 1.2);
  });

  it("never gives two neighbours the same colour", () => {
    for (let i = 1; i < bulbs.length; i++) {
      expect(bulbs[i].colorIndex).not.toBe(bulbs[i - 1].colorIndex);
    }
  });

  it("keeps bulbs clear of the hooks", () => {
    for (const bulb of bulbs) {
      for (const hook of HOOKS) expect(Math.abs(bulb.x - hook.x)).toBeGreaterThanOrEqual(20);
    }
  });

  it("varies the twinkle pattern and phase, and keeps bulbs hanging nearly straight", () => {
    expect(new Set(bulbs.map((b) => b.pattern)).size).toBe(3);
    for (const bulb of bulbs) {
      expect(bulb.delay).toBeGreaterThanOrEqual(0);
      expect(bulb.delay).toBeLessThan(4);
      expect(Math.abs(bulb.tilt)).toBeLessThanOrEqual(7);
    }
  });
});
