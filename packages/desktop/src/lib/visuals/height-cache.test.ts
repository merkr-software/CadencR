// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

type HeightCache = typeof import("./height-cache");
let heights: HeightCache;

/** The module as a fresh launch of the app loads it. */
async function relaunch(): Promise<void> {
  window.dispatchEvent(new Event("pagehide"));
  vi.resetModules();
  heights = await import("./height-cache");
}

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  heights = await import("./height-cache");
});

describe("visual heights", () => {
  it("are known again after a restart", async () => {
    heights.rememberHeight("<p>chart</p>", 1258, 370);
    await relaunch();
    expect(heights.rememberedHeight("<p>chart</p>", 370)).toBe(1258);
    expect(heights.rememberedHeight("<p>other</p>", 370)).toBeUndefined();
  });

  it("are kept per width: a phone held both ways", () => {
    heights.rememberHeight("v", 1258, 370);
    heights.rememberHeight("v", 640, 800);
    expect(heights.rememberedHeight("v", 370)).toBe(1258);
    expect(heights.rememberedHeight("v", 800)).toBe(640);
  });

  it("answer for the width visuals were last drawn at before the frame's is known", () => {
    heights.rememberHeight("v", 1258, 370);
    heights.rememberHeight("v", 640, 800);
    heights.rememberHeight("w", 100, 372);
    expect(heights.rememberedHeight("v")).toBe(1258);
  });

  it("replace the one taken at the same width", () => {
    heights.rememberHeight("v", 500, 370);
    heights.rememberHeight("v", 700, 371);
    expect(heights.rememberedHeight("v", 370)).toBe(700);
  });

  it("remember a visual the user expanded, over its clipped heights", async () => {
    heights.rememberHeight("v", 1600, 370);
    heights.rememberHeight("v", 1600, 800);
    heights.rememberExpanded("v", 4200, 370);
    await relaunch();
    expect(heights.rememberedExpanded("v")).toBe(true);
    expect(heights.rememberedHeight("v", 370)).toBe(4200);
  });
});
