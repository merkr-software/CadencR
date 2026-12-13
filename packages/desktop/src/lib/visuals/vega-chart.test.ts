// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TopLevelSpec } from "vega-lite";
import {
  fitsContainerHeight,
  fitsContainerWidth,
  parseVegaLiteSpec,
  renderVegaLite,
  resizeToContainer,
  sanitizeVegaLiteSpec,
} from "./vega-chart";

const BAR: TopLevelSpec = {
  data: {
    values: [
      { a: "x", b: 3 },
      { a: "y", b: 5 },
    ],
  },
  mark: "bar",
  encoding: {
    x: { field: "a", type: "nominal" },
    y: { field: "b", type: "quantitative" },
  },
};

/** A unit spec faceted into one column per `a`: a composition of small cells. */
const FACETED = {
  ...BAR,
  encoding: { ...BAR.encoding, column: { field: "a", type: "nominal" } },
} as TopLevelSpec;

describe("parseVegaLiteSpec", () => {
  it("accepts a JSON object", () => {
    expect(parseVegaLiteSpec('{"mark": "bar"}')).toEqual({
      ok: true,
      spec: { mark: "bar" },
    });
  });

  it("distinguishes invalid JSON from non-object specs", () => {
    const invalid = parseVegaLiteSpec('{"mark": "bar",}');
    expect(invalid.ok).toBe(false);
    expect(invalid).toEqual({
      ok: false,
      error: { kind: "invalidJson", detail: expect.any(String) },
    });
    expect(parseVegaLiteSpec("[1, 2]")).toEqual({
      ok: false,
      error: { kind: "expectedObject" },
    });
  });
});

describe("sanitizeVegaLiteSpec", () => {
  it("drops the keys the app owns: theme, inset, sizing and schema", () => {
    const spec = {
      ...BAR,
      $schema: "https://vega.github.io/schema/vega-lite/v5.json",
      config: { view: { stroke: "black" } },
      background: "white",
      padding: 20,
      autosize: "pad",
      height: 180,
      title: "Kept",
    } as TopLevelSpec;
    expect(sanitizeVegaLiteSpec(spec)).toEqual({ ...BAR, height: 180, title: "Kept" });
  });

  it("drops the width of single and layered views so they fill the conversation", () => {
    expect(sanitizeVegaLiteSpec({ ...BAR, width: 300 })).toEqual(BAR);
    const layered = { layer: [BAR], width: "container" } as unknown as TopLevelSpec;
    expect(sanitizeVegaLiteSpec(layered)).toEqual({ layer: [BAR] });
  });

  it("keeps the width of compositions, which sizes their sub-views", () => {
    const concat = { hconcat: [BAR, BAR], width: 200 } as unknown as TopLevelSpec;
    expect(sanitizeVegaLiteSpec(concat)).toEqual(concat);
  });

  it("keeps the cell width of a unit spec faceted through its encoding", () => {
    for (const channel of ["row", "column", "facet"]) {
      const faceted = {
        ...BAR,
        width: 120,
        encoding: { ...BAR.encoding, [channel]: { field: "a", type: "nominal" } },
      } as TopLevelSpec;
      expect(sanitizeVegaLiteSpec(faceted)).toEqual(faceted);
    }
  });

  it("keeps a band step width, which is not a pixel width", () => {
    const stepped = { ...BAR, width: { step: 24 } } as TopLevelSpec;
    expect(sanitizeVegaLiteSpec(stepped)).toEqual(stepped);
  });

  it("runs on every parsed spec", () => {
    expect(parseVegaLiteSpec('{"mark": "bar", "width": 300, "config": {}}')).toEqual({
      ok: true,
      spec: { mark: "bar" },
    });
  });
});

describe("fitsContainerWidth", () => {
  it("fills single and layered views that set no width", () => {
    expect(fitsContainerWidth(BAR)).toBe(true);
    expect(fitsContainerWidth({ layer: [] } as unknown as TopLevelSpec)).toBe(true);
  });

  it("leaves explicit widths and compositions alone", () => {
    expect(fitsContainerWidth({ ...BAR, width: 300 })).toBe(false);
    expect(fitsContainerWidth({ ...BAR, width: { step: 24 } } as TopLevelSpec)).toBe(false);
    expect(fitsContainerWidth(FACETED)).toBe(false);
    expect(fitsContainerWidth({ hconcat: [BAR, BAR] } as TopLevelSpec)).toBe(false);
  });
});

describe("fitsContainerHeight", () => {
  it("fills single and layered views that set no height", () => {
    expect(fitsContainerHeight(BAR)).toBe(true);
    expect(fitsContainerHeight({ layer: [] } as unknown as TopLevelSpec)).toBe(true);
  });

  it("leaves explicit heights and compositions alone", () => {
    expect(fitsContainerHeight({ ...BAR, height: 240 })).toBe(false);
    expect(fitsContainerHeight(FACETED)).toBe(false);
    expect(fitsContainerHeight({ vconcat: [BAR, BAR] } as TopLevelSpec)).toBe(false);
  });
});

describe("renderVegaLite", () => {
  afterEach(() => vi.restoreAllMocks());

  it("renders SVG without generating code from strings", async () => {
    // The packaged renderer CSP has no 'unsafe-eval': expressions must be interpreted.
    const FunctionSpy = vi.spyOn(globalThis, "Function");
    const container = document.createElement("div");
    document.body.append(container);
    const view = await renderVegaLite(
      container,
      { ...BAR, transform: [{ calculate: "datum.b * 2", as: "c" }] },
      {},
    );
    expect(container.querySelector("svg")).not.toBeNull();
    expect(FunctionSpy).not.toHaveBeenCalled();
    view.finalize();
  });

  it("hands hover tooltips to the given handler", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const tooltip = vi.fn();
    const view = await renderVegaLite(
      container,
      { ...BAR, mark: { type: "bar", tooltip: true } },
      {},
      {
        tooltip,
      },
    );
    // `tooltip()` with no argument reads the handler back (untyped in vega-typings).
    expect((view as unknown as { tooltip(): unknown }).tooltip()).toBe(tooltip);
    view.finalize();
  });

  it("refuses external data", async () => {
    const container = document.createElement("div");
    const spec = {
      ...BAR,
      data: { url: "https://example.com/data.json" },
    } as TopLevelSpec;
    await expect(renderVegaLite(container, spec, {})).rejects.toThrow(
      /cannot load external resources/,
    );
  });

  it("keeps a faceted spec's cell width instead of stretching each cell", async () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 800 });
    document.body.append(container);
    const spec = parseVegaLiteSpec(JSON.stringify({ ...FACETED, width: 120 }));
    if (!spec.ok) throw new Error("expected a spec");
    const view = await renderVegaLite(container, spec.spec, {});
    // Two 120px cells plus axes: not 800px-wide cells (nor the empty chart fit-x gives a facet).
    const width = Number(container.querySelector("svg")?.getAttribute("width"));
    expect(width).toBeGreaterThan(240);
    expect(width).toBeLessThan(500);
    view.finalize();
  });

  it("fits height in fullscreen even when initial clientHeight is 0 and updates on resize", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const view = await renderVegaLite(container, BAR, {}, { fitHeight: true });
    const svg = container.querySelector("svg");
    expect(Number(svg?.getAttribute("height"))).toBe(200);

    await resizeToContainer(view, BAR, 900, 620);
    expect(Number(svg?.getAttribute("width"))).toBe(900);
    expect(Number(svg?.getAttribute("height"))).toBe(620);
    view.finalize();
  });
});
