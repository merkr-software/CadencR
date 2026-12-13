// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Item } from "vega";
import type { TopLevelSpec } from "vega-lite";
import { renderVegaLite } from "./vega-chart";
import { createVegaTooltip, formatTooltipValue, tooltipContent } from "./vega-tooltip";

describe("formatTooltipValue", () => {
  it("groups integers and rounds decimals by magnitude", () => {
    expect(formatTooltipValue(12_845, "en-US")).toBe("12,845");
    expect(formatTooltipValue(1234.567, "en-US")).toBe("1234.6");
    expect(formatTooltipValue("2024", "en-US")).toBe("2024");
    expect(formatTooltipValue(3.14159, "en-US")).toBe("3.14");
    expect(formatTooltipValue(0.012345, "en-US")).toBe("0.0123");
    expect(formatTooltipValue(-42.5, "en-US")).toBe("-42.5");
  });

  it("follows the locale", () => {
    expect(formatTooltipValue(12_845.5, "fr-FR")).toBe("12\u202f845,5");
  });

  it("keeps strings, marks missing values and serializes objects", () => {
    expect(formatTooltipValue("desktop", "en-US")).toBe("desktop");
    expect(formatTooltipValue(null, "en-US")).toBe("—");
    expect(formatTooltipValue(undefined, "en-US")).toBe("—");
    expect(formatTooltipValue(true, "en-US")).toBe("true");
    expect(formatTooltipValue(Number.NaN, "en-US")).toBe("NaN");
    expect(formatTooltipValue({ a: 1 }, "en-US")).toBe('{"a":1}');
    expect(formatTooltipValue("x".repeat(400), "en-US")).toHaveLength(160);
  });

  it("names a cyclic value instead of failing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(formatTooltipValue(cyclic, "en-US")).toBe("[object]");
  });
});

describe("tooltipContent", () => {
  it("lists an object's fields, with `title` as the header and `image` left out", () => {
    expect(
      tooltipContent({ title: "desktop", tests: 12_845, image: "data:x", share: 0.42 }, "en-US"),
    ).toEqual({
      title: "desktop",
      entries: [
        { key: "tests", value: "12,845" },
        { key: "share", value: "0.42" },
      ],
    });
  });

  it("shows a scalar as a single line and nothing for empty values", () => {
    expect(tooltipContent(12.5, "en-US")).toEqual({ title: "12.5", entries: [] });
    expect(tooltipContent(null, "en-US")).toBeNull();
    expect(tooltipContent("", "en-US")).toBeNull();
    expect(tooltipContent({}, "en-US")).toBeNull();
  });
});

describe("createVegaTooltip", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const item = { fill: "#2db47d" } as unknown as Item;
  const move = (x: number, y: number) => new MouseEvent("mousemove", { clientX: x, clientY: y });
  const shownTooltip = () => document.body.querySelector<HTMLElement>('[role="tooltip"]');
  const chart = () => {
    const container = document.createElement("div");
    document.body.append(container);
    return container;
  };

  it("shows the fields on the tooltip surface next to the pointer and hides on leave", () => {
    const tooltip = createVegaTooltip(chart(), () => "en-US");
    tooltip.handler(null, move(40, 50), item, { pkg: "desktop", tests: 12_845 });
    const root = shownTooltip();
    expect(root).not.toBeNull();
    // The theme slot gives it the overlay material (Frost, textures) of the app's tooltips.
    expect(root?.dataset.slot).toBe("tooltip-content");
    expect(root?.className).toContain("bg-popover");
    expect(root?.textContent).toBe("pkgdesktoptests12,845");
    expect(root?.style.transform).toBe("translate(52px, 62px)");
    // The mark's color leads the first field when there is no title, as a chart-key square.
    const swatch = root?.querySelector<HTMLElement>('[class~="rounded-[2px]"]');
    expect(swatch?.style.background).toBe("#2db47d");

    tooltip.handler(null, move(40, 50), item, null);
    expect(shownTooltip()).toBeNull();
    tooltip.destroy();
  });

  it("stays the last element of the body, above anything opened since", () => {
    const tooltip = createVegaTooltip(chart(), () => "en-US");
    tooltip.handler(null, move(1, 1), item, "a");
    const dialog = document.createElement("div");
    document.body.append(dialog);
    tooltip.handler(null, move(2, 2), item, "a");
    expect(document.body.lastElementChild?.getAttribute("role")).toBe("tooltip");
    tooltip.destroy();
  });

  it("follows the pointer over the same mark without rebuilding or measuring", () => {
    const tooltip = createVegaTooltip(chart(), () => "en-US");
    const value = { pkg: "desktop" };
    tooltip.handler(null, move(1, 1), item, value);
    const root = shownTooltip();
    const content = root?.firstElementChild;
    const measure = vi.spyOn(root as HTMLElement, "getBoundingClientRect");
    tooltip.handler(null, move(30, 40), item, value);
    expect(root?.firstElementChild).toBe(content);
    expect(measure).not.toHaveBeenCalled();
    expect(root?.style.transform).toBe("translate(42px, 52px)");

    tooltip.handler(null, move(30, 40), item, { pkg: "service" });
    expect(root?.textContent).toBe("pkgservice");
    expect(measure).toHaveBeenCalledTimes(1);
    tooltip.destroy();
  });

  it("listens to the page only while shown", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const tooltip = createVegaTooltip(chart(), () => "en-US");
    expect(add).not.toHaveBeenCalled();
    tooltip.handler(null, move(1, 1), item, "a");
    tooltip.handler(null, move(2, 2), item, "a");
    expect(add.mock.calls.map(([type]) => type)).toEqual(["scroll", "blur"]);
    tooltip.handler(null, move(2, 2), item, null);
    expect(remove.mock.calls.map(([type]) => type)).toEqual(["scroll", "blur"]);
    tooltip.destroy();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("hides on scroll, blur, a hidden page, leaving the chart, and destroy", () => {
    const container = chart();
    const tooltip = createVegaTooltip(container, () => "en-US");
    const hiders: Array<() => void> = [
      () => window.dispatchEvent(new Event("scroll")),
      () => window.dispatchEvent(new Event("blur")),
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      },
      () => container.dispatchEvent(new Event("pointerleave")),
      () => tooltip.destroy(),
    ];
    for (const hideTooltip of hiders) {
      tooltip.handler(null, move(1, 1), item, "a");
      expect(shownTooltip()).not.toBeNull();
      hideTooltip();
      expect(shownTooltip()).toBeNull();
    }
  });
});

describe("chart tooltips from a compiled Vega-Lite spec", () => {
  afterEach(() => document.body.replaceChildren());
  const shownTooltip = () => document.body.querySelector<HTMLElement>('[role="tooltip"]');

  it("formats the numbers Vega-Lite hands over as text", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const tooltip = createVegaTooltip(container, () => "en-US");
    const handler = vi.fn(tooltip.handler);
    const spec: TopLevelSpec = {
      data: { values: [{ pkg: "desktop", tests: 1234.567, share: 0.4213 }] },
      mark: "bar",
      encoding: {
        x: { field: "pkg", type: "nominal" },
        y: { field: "tests", type: "quantitative" },
        tooltip: [
          { field: "pkg", type: "nominal" },
          { field: "tests", type: "quantitative" },
          { field: "share", type: "quantitative", format: ".1%" },
        ],
      },
    };
    const view = await renderVegaLite(container, spec, {}, { tooltip: handler });
    const bar = container.querySelector(".mark-rect path");
    expect(bar).not.toBeNull();
    bar?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));

    // What the handler receives: quantities already turned into plain text.
    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0]?.[3]).toEqual({
      pkg: "desktop",
      tests: "1234.567",
      share: "42.1%",
    });
    expect(shownTooltip()?.textContent).toBe("pkgdesktoptests1234.6share42.1%");
    view.finalize();
    tooltip.destroy();
  });
});
