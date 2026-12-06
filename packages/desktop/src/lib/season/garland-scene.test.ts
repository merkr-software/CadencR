import { describe, expect, it } from "vitest";
import { BAUBLE_COLOR_COUNT, BULB_COLOR_COUNT, buildGarlandScene } from "./garland-scene";

describe("buildGarlandScene", () => {
  it("builds a pine garland and a string of lights", () => {
    const { pine, lights } = buildGarlandScene(1000);

    expect(pine.rope.startsWith("M")).toBe(true);
    expect(pine.needles.dark.length).toBeGreaterThan(0);
    expect(pine.ornaments.length).toBeGreaterThan(0);
    expect(pine.bows.length).toBeGreaterThan(0);
    expect(lights.wire.startsWith("M")).toBe(true);
    expect(lights.bulbs.length).toBeGreaterThan(0);
  });

  it("only refers to colours the renderer has", () => {
    const { pine, lights } = buildGarlandScene(1400);

    for (const ornament of pine.ornaments)
      expect(ornament.colorIndex).toBeLessThan(BAUBLE_COLOR_COUNT);
    for (const bulb of lights.bulbs) expect(bulb.colorIndex).toBeLessThan(BULB_COLOR_COUNT);
  });

  it("keeps the whole garland in a thin band along the top edge", () => {
    const { pine, lights } = buildGarlandScene(1200);

    for (const bulb of lights.bulbs) expect(bulb.y).toBeLessThan(26);
    for (const ornament of pine.ornaments) expect(ornament.y).toBeLessThan(16);
    for (const bow of pine.bows) expect(bow.y).toBeLessThan(10);
  });

  it("ties bows only at hooks that are on screen", () => {
    const { pine } = buildGarlandScene(900);

    for (const bow of pine.bows) {
      expect(bow.x).toBeGreaterThan(-8);
      expect(bow.x).toBeLessThan(900 + 16 + 8);
    }
  });

  it("builds the same scene for widths in the same bucket", () => {
    expect(buildGarlandScene(1000)).toEqual(buildGarlandScene(1005));
  });

  it("keeps the left part unchanged as the window widens", () => {
    const narrow = buildGarlandScene(800);
    const wide = buildGarlandScene(1600);

    expect(wide.lights.bulbs.slice(0, narrow.lights.bulbs.length)).toEqual(narrow.lights.bulbs);
    expect(wide.pine.rope.startsWith(narrow.pine.rope.slice(0, 40))).toBe(true);
  });
});

describe("buildGarlandScene drawn smaller", () => {
  it("keeps the bulbs' on-screen spacing instead of packing more of them", () => {
    const full = buildGarlandScene(1600).lights.bulbs.length;
    const small = buildGarlandScene(1600, false, 0.6).lights.bulbs.length;
    expect(small).toBeLessThan(full * 0.7);
    expect(small).toBeGreaterThan(full * 0.5);
  });

  it("keeps the pine as dense as its design", () => {
    const full = buildGarlandScene(1600).pine;
    expect(buildGarlandScene(1600, false, 0.6).pine).toEqual(full);
  });
});

describe("buildGarlandScene with the garland fastened on the left", () => {
  it("ties the first bow just inside the left edge, with nothing hanging left of it", () => {
    const { pine, lights } = buildGarlandScene(1000, true);

    expect(pine.bows[0]).toEqual({ x: 14, y: pine.bows[0].y });
    expect(pine.rope.startsWith("M14 ")).toBe(true);
    expect(lights.wire.startsWith("M14 ")).toBe(true);
    for (const ornament of pine.ornaments) expect(ornament.x).toBeGreaterThan(14);
    for (const bulb of lights.bulbs) expect(bulb.x).toBeGreaterThan(14);
  });

  it("lets the garland come in from beyond the edge otherwise", () => {
    const { pine } = buildGarlandScene(1000, false);

    expect(pine.rope.startsWith("M-120 ")).toBe(true);
    expect(pine.bows[0].x).toBeGreaterThan(0);
  });
});
