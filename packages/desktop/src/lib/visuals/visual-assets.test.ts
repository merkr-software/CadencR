import { describe, expect, it, vi } from "vitest";
import { loadVisualAssets } from "./visual-assets";

const CHECK = [["path", { d: "M20 6 9 17l-5-5" }]] as const;

const iconData = vi.hoisted(() =>
  vi.fn(() => ({ VISUAL_ICON_TABLE: { check: CHECK, database: CHECK, rocket: CHECK } })),
);

const lucide = vi.hoisted(() =>
  vi.fn(() => ({ default: { check: CHECK, layout: CHECK, radio: CHECK } })),
);

vi.mock("./visual-icon-data", () => iconData());
vi.mock("visual-lib:lucide", () => lucide());
vi.mock("visual-lib:d3", () => ({ default: "window.d3 = {};" }));
vi.mock("visual-lib:chart.js", () => ({ default: "window.Chart = {};" }));
vi.mock("visual-lib:diagram", () => ({ default: "window.dagre = {};" }));
vi.mock("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline", () => ({
  default: "data:font/woff2;base64,AA==",
}));

describe("loadVisualAssets", () => {
  it("loads the font and the requested libraries, and no icon shapes for a visual naming none", async () => {
    const assets = await loadVisualAssets(["d3"], []);
    expect(assets).toEqual({
      fontDataUrl: "data:font/woff2;base64,AA==",
      libraries: { d3: "window.d3 = {};" },
      icons: {},
    });
    expect(iconData).not.toHaveBeenCalled();
  });

  it("carries only the icons named, retrying a failed load and sharing a good one", async () => {
    iconData.mockImplementationOnce(() => {
      throw new Error("chunk failed");
    });
    await expect(loadVisualAssets([], ["check"])).rejects.toThrow();
    const assets = await loadVisualAssets([], ["check", "rocket"]);
    expect(assets.icons).toEqual({ check: CHECK, rocket: CHECK });
    await expect(loadVisualAssets([], ["database"])).resolves.toMatchObject({
      icons: { database: CHECK },
    });
    expect(iconData).toHaveBeenCalledTimes(2);
    expect(lucide).not.toHaveBeenCalled();
  });

  it("falls back to all of Lucide for a name outside the list, leaving out unknown ones", async () => {
    const assets = await loadVisualAssets([], ["check", "layout", "unicorn"]);
    expect(assets.icons).toEqual({ check: CHECK, layout: CHECK });
    expect(lucide).toHaveBeenCalledTimes(1);
  });
});
