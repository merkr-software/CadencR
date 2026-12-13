// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visualBridgeScript } from "./visual-bridge";
import type { VisualIconTable } from "./visual-icons";

const ICONS: VisualIconTable = {
  check: [["path", { d: "M20 6 9 17l-5-5" }]],
};

interface BridgeApi {
  icon: (name: string) => SVGSVGElement | null;
  spark: (target: unknown, values: unknown, options?: Record<string, unknown>) => SVGSVGElement;
}

let frames: FrameRequestCallback[] = [];
let reducedMotion = false;
/** Each test's bridge watches the shared document: stop it before the next test boots another. */
let observers: MutationObserver[] = [];

class TrackedMutationObserver extends MutationObserver {
  constructor(callback: MutationCallback) {
    super(callback);
    observers.push(this);
  }
}

/** Runs the bridge over `html`, as the frame does once the document is parsed. */
function boot(html: string, icons: VisualIconTable = ICONS): BridgeApi {
  document.body.innerHTML = html;
  new Function(visualBridgeScript(["#2db47d"], icons))();
  return (window as unknown as { cadencr: BridgeApi }).cadencr;
}

function runFrames(now: number) {
  const pending = frames;
  frames = [];
  for (const frame of pending) frame(now);
}

beforeEach(() => {
  frames = [];
  reducedMotion = false;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reducedMotion && query.includes("reduce"),
  }));
  vi.stubGlobal("MutationObserver", TrackedMutationObserver);
});

afterEach(() => {
  for (const observer of observers) observer.disconnect();
  observers = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("icons", () => {
  it("draws data-icon elements the document carries and leaves unknown ones empty", () => {
    const api = boot('<i id="a" data-icon="check"></i><i id="b" data-icon="unicorn"></i>');
    const svg = document.querySelector("#a > svg");
    expect(svg?.getAttribute("stroke")).toBe("currentColor");
    expect(svg?.querySelector("path")?.getAttribute("d")).toBe("M20 6 9 17l-5-5");
    expect(document.querySelector("#b")?.childNodes).toHaveLength(0);
    expect(api.icon("unicorn")).toBeNull();
    expect(api.icon("check")?.tagName.toLowerCase()).toBe("svg");
    expect(api.icon("check")).not.toBe(api.icon("check"));
  });

  it("reports each unknown icon name once", async () => {
    const post = vi.spyOn(window, "postMessage");
    boot('<i data-icon="alert-triangle"></i><i data-icon="alert-triangle"></i><i id="h"></i>');
    const host = document.querySelector("#h")!;
    host.innerHTML = '<i data-icon="alert-triangle"></i><i data-icon="Check"></i>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    const errors = post.mock.calls
      .map(([message]) => message as { type: string; message?: string })
      .filter((message) => message.type === "cadencr-visual:error")
      .map((message) => message.message);
    expect(errors).toEqual(['Unknown icon "alert-triangle"', 'Unknown icon "Check"']);
  });

  it("draws icons added after boot", async () => {
    boot("<div id='host'></div>");
    document.querySelector("#host")!.innerHTML = '<span data-icon="check"></span>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector("#host svg")).not.toBeNull();
  });
});

describe("tabs", () => {
  const TABS = `<div class="tabs"><div class="tab-list">
      <button data-tab="a">A</button><button data-tab="b" class="active">B</button></div>
    <div data-panel="a">first</div><div data-panel="b">second</div></div>`;

  it("shows the active tab's panel and switches on click", () => {
    boot(TABS);
    const panel = (key: string) => document.querySelector<HTMLElement>(`[data-panel="${key}"]`)!;
    const button = (key: string) => document.querySelector<HTMLElement>(`[data-tab="${key}"]`)!;
    expect(panel("a").hidden).toBe(true);
    expect(panel("b").hidden).toBe(false);
    button("a").click();
    expect(panel("a").hidden).toBe(false);
    expect(panel("b").hidden).toBe(true);
    expect(button("a").classList.contains("active")).toBe(true);
    expect(button("b").getAttribute("aria-selected")).toBe("false");
  });
});

describe("count-up", () => {
  it.each([
    ["+76,1k", "+0,0k"],
    ["1 284 files", "0 files"],
    ["96.4 %", "0.0 %"],
    ["$1,284.50", "$0.00"],
    ["0.125 s", "0.000 s"],
  ])("counts %s up from zero keeping its format", (text, first) => {
    boot(`<span data-count>${text}</span>`);
    const element = document.querySelector("[data-count]")!;
    expect(element.textContent).toBe(first);
    runFrames(0);
    runFrames(300);
    expect(element.textContent).not.toBe(text);
    runFrames(10_000);
    expect(element.textContent).toBe(text);
  });

  it("keeps grouping in intermediate values", () => {
    boot("<b data-count>12 345 rows</b>");
    runFrames(0);
    runFrames(300);
    expect(document.querySelector("b")!.textContent).toMatch(/^\d{1,2} \d{3} rows$/);
  });

  it("stays still when the app's animations are off or the visual painted before", () => {
    document.documentElement.setAttribute("data-animations", "off");
    try {
      boot("<span data-count>42</span>");
      expect(document.querySelector("span")!.textContent).toBe("42");
      expect(frames).toHaveLength(0);
    } finally {
      document.documentElement.removeAttribute("data-animations");
    }
  });

  it("leaves text without a number, and everything under reduced motion", () => {
    reducedMotion = true;
    boot("<span data-count>n/a</span><span data-count>42</span>");
    expect([...document.querySelectorAll("span")].map((span) => span.textContent)).toEqual([
      "n/a",
      "42",
    ]);
  });
});

describe("spark", () => {
  function sized(id: string, width: number): HTMLElement {
    const element = document.getElementById(id)!;
    Object.defineProperty(element, "clientWidth", { configurable: true, value: width });
    return element;
  }

  it("draws a line with its last point marked, in the requested tone", () => {
    const api = boot('<div id="s"></div>');
    const svg = api.spark(sized("s", 120), [3, 5, 4, 8], { tone: "success" });
    expect(svg.getAttribute("viewBox")).toBe("0 0 120 28");
    expect(svg.querySelectorAll("path")).toHaveLength(1);
    expect(svg.querySelector("circle")?.getAttribute("style")).toContain("var(--acc-green)");
  });

  it("draws areas and bars, skipping values that are not numbers", () => {
    const api = boot('<div id="a"></div><div id="b"></div>');
    const area = api.spark(sized("a", 100), [1, 2, 3], { kind: "area", tone: "--chart-2" });
    expect(area.querySelectorAll("path")).toHaveLength(2);
    expect(area.innerHTML).toContain("var(--chart-2)");
    const bars = api.spark(sized("b", 100), [1, null, "x", 4, 2], { kind: "bar", height: 40 });
    expect(bars.querySelectorAll("rect")).toHaveLength(3);
    expect(bars.getAttribute("height")).toBe("40");
  });

  it("only splices a variable name in as a tone", () => {
    const api = boot('<div id="s"></div>');
    const svg = api.spark(sized("s", 100), [1, 2], { tone: "--x); background: url(evil)" });
    expect(svg.innerHTML).not.toContain("evil");
    expect(svg.querySelector("circle")?.getAttribute("style")).toContain("var(--primary)");
  });

  it("draws a huge series as a path bounded by the width", () => {
    const api = boot('<div id="s"></div>');
    const values = Array.from({ length: 300_000 }, (_, index) => Math.sin(index / 500) * index);
    values[123_456] = 1e9;
    const svg = api.spark(sized("s", 100), values);
    const points = svg.querySelector("path")!.getAttribute("d")!.split(/[ML]/).filter(Boolean);
    expect(points.length).toBeLessThanOrEqual(201);
    // The spike survives sampling: it sets the top of the scale.
    expect(points.some((point) => point.endsWith(",3.0"))).toBe(true);
    const last = svg.querySelector("circle")!;
    expect(Number(last.getAttribute("cx"))).toBeCloseTo(97);
  });

  it("reports a missing element instead of throwing", () => {
    const post = vi.spyOn(window, "postMessage");
    const api = boot("");
    expect(api.spark("#nope", [1, 2])).toBeNull();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "cadencr-visual:error",
        message: expect.stringContaining("#nope"),
      }),
      "*",
    );
  });
});
