// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { measureSurfaces, scanSeasonSurfaces, scrollerGroup } from "./surfaces";

/** The rects alone: these tests are about where snow can rest, not which element holds it. */
const collectSeasonSurfaces = () => scanSeasonSurfaces().map((entry) => entry.rect);

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectOf({ x, y, w, h }: Box): DOMRect {
  return {
    x,
    y,
    width: w,
    height: h,
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
    toJSON: () => ({}),
  } as DOMRect;
}

function surface(
  box: Box,
  attrs: Record<string, string> = { "data-season-surface": "box" },
  parent: HTMLElement = document.body,
): HTMLElement {
  const el = document.createElement("div");
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.getBoundingClientRect = () => rectOf(box);
  parent.appendChild(el);
  return el;
}

function container(attr: string, box: Box): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(attr, "");
  el.getBoundingClientRect = () => rectOf(box);
  document.body.appendChild(el);
  return el;
}

function mockCornerRadius(radius: string): void {
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    () => ({ borderTopLeftRadius: radius }) as CSSStyleDeclaration,
  );
}

describe("collectSeasonSurfaces", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerHeight", { value: 1000, configurable: true });
    mockCornerRadius("0px");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("lists a visible surface with its top edge and width", () => {
    surface({ x: 100, y: 300, w: 200, h: 40 }, { "data-season-surface": "prompt-box" });
    expect(collectSeasonSurfaces()).toEqual([{ id: "prompt-box", x: 100, y: 300, width: 200 }]);
  });

  it("flags a surface inert when its element opts out of holding snow", () => {
    surface(
      { x: 0, y: 100, w: 300, h: 40 },
      { "data-season-surface": "away", "data-season-inert": "" },
    );
    surface({ x: 0, y: 200, w: 300, h: 40 }, { "data-season-surface": "focused" });
    expect(collectSeasonSurfaces()).toEqual([
      { id: "away", x: 0, y: 100, width: 300, inert: true },
      { id: "focused", x: 0, y: 200, width: 300 },
    ]);
  });

  it("insets the snow-bearing span by the box's corner radius", () => {
    mockCornerRadius("6px");
    surface({ x: 100, y: 300, w: 200, h: 40 });
    expect(collectSeasonSurfaces()).toEqual([{ id: "box", x: 106, y: 300, width: 188 }]);
  });

  it("caps the inset on pill-shaped boxes", () => {
    mockCornerRadius("9999px");
    surface({ x: 100, y: 300, w: 200, h: 40 });
    const [span] = collectSeasonSurfaces();
    expect(span.x).toBe(112);
    expect(span.width).toBe(176);
  });

  it("prefixes the name with the enclosing message block id", () => {
    const block = document.createElement("div");
    block.setAttribute("data-block-id", "msg-7");
    document.body.appendChild(block);
    surface({ x: 0, y: 200, w: 300, h: 60 }, { "data-season-surface": "error" }, block);
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["msg-7/error"]);
  });

  it("keeps ids unique when two elements share a surface name", () => {
    surface({ x: 0, y: 100, w: 300, h: 40 }, { "data-season-surface": "prompt-box" });
    surface({ x: 400, y: 100, w: 300, h: 40 }, { "data-season-surface": "prompt-box" });
    const ids = collectSeasonSurfaces().map((s) => s.id);
    // The first one in document order keeps the bare name, the other is suffixed.
    expect(ids[0]).toBe("prompt-box");
    expect(ids[1]).toMatch(/^prompt-box#\d+$/);
  });

  it("leaves the snow on screen alone when another element takes the same name", () => {
    const first = surface({ x: 0, y: 100, w: 300, h: 40 }, { "data-season-surface": "prompt-box" });
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["prompt-box"]);
    // A second composer mounts, as a hidden workspace does when it is opened.
    const second = surface(
      { x: 0, y: 400, w: 300, h: 40 },
      { "data-season-surface": "prompt-box" },
    );
    const both = collectSeasonSurfaces();
    expect(both[0].id).toBe("prompt-box");
    expect(both[1].id).toMatch(/^prompt-box#\d+$/);
    // It leaves again: the one on screen still owns its drift.
    second.remove();
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["prompt-box"]);
    first.remove();
  });

  it("keeps a duplicate's id when the other one scrolls out of view", () => {
    const first = surface({ x: 0, y: 100, w: 300, h: 40 }, { "data-season-surface": "feature-1" });
    surface({ x: 0, y: 200, w: 300, h: 40 }, { "data-season-surface": "feature-1" });
    const [, second] = collectSeasonSurfaces().map((s) => s.id);
    // The first scrolls out of view: the second must not fall back to the bare
    // name, or it would inherit the drift the first one left behind.
    first.getBoundingClientRect = () => rectOf({ x: 0, y: -40, w: 300, h: 40 });
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual([second]);
  });

  it("gives an unnamed surface a stable per-element id", () => {
    surface({ x: 0, y: 100, w: 300, h: 40 }, { "data-season-surface": "" });
    const first = collectSeasonSurfaces()[0].id;
    expect(first).toMatch(/^el-\d+$/);
    expect(collectSeasonSurfaces()[0].id).toBe(first);
  });

  it("skips boxes that are hidden, tiny or outside the viewport", () => {
    surface({ x: 0, y: 100, w: 0, h: 40 }, { "data-season-surface": "hidden" });
    surface({ x: 0, y: 100, w: 300, h: 2 }, { "data-season-surface": "sliver" });
    surface({ x: 0, y: -20, w: 300, h: 40 }, { "data-season-surface": "above" });
    surface({ x: 0, y: 1500, w: 300, h: 40 }, { "data-season-surface": "below" });
    surface({ x: 0, y: 100, w: 300, h: 40 }, { "data-season-surface": "ok" });
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["ok"]);
  });

  it("skips a box whose top edge is scrolled out of its scroller", () => {
    const scroller = container("data-virtuoso-scroller", { x: 100, y: 100, w: 500, h: 300 });
    surface({ x: 100, y: 80, w: 500, h: 60 }, { "data-season-surface": "clipped-top" }, scroller);
    surface(
      { x: 100, y: 420, w: 500, h: 60 },
      { "data-season-surface": "clipped-bottom" },
      scroller,
    );
    surface({ x: 100, y: 150, w: 500, h: 60 }, { "data-season-surface": "visible" }, scroller);
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["visible"]);
  });

  it("tags surfaces with the scroller they live in", () => {
    const scroller = container("data-virtuoso-scroller", { x: 100, y: 100, w: 500, h: 600 });
    surface({ x: 100, y: 150, w: 500, h: 60 }, { "data-season-surface": "a" }, scroller);
    surface({ x: 100, y: 300, w: 500, h: 60 }, { "data-season-surface": "b" }, scroller);
    surface({ x: 0, y: 20, w: 90, h: 60 }, { "data-season-surface": "free" });

    const [a, b, free] = collectSeasonSurfaces();
    expect(a.group).toBeDefined();
    expect(b.group).toBe(a.group);
    expect(free.group).toBeUndefined();
    expect(scrollerGroup(scroller)).toBe(a.group);
  });

  it("gives different scrollers different groups", () => {
    const first = container("data-virtuoso-scroller", { x: 0, y: 100, w: 300, h: 600 });
    const second = container("data-radix-scroll-area-viewport", { x: 400, y: 100, w: 300, h: 600 });
    surface({ x: 0, y: 150, w: 300, h: 60 }, { "data-season-surface": "a" }, first);
    surface({ x: 400, y: 150, w: 300, h: 60 }, { "data-season-surface": "b" }, second);

    const [a, b] = collectSeasonSurfaces();
    expect(a.group).not.toBe(b.group);
  });

  it.each([
    ["a plain overflow scroller marked as one", "data-season-clip"],
    ["the transcript", "data-transcript-scroller"],
  ])("clips %s", (_name, attribute) => {
    const scroller = container(attribute, { x: 100, y: 100, w: 500, h: 300 });
    surface({ x: 100, y: 80, w: 500, h: 60 }, { "data-season-surface": "scrolled-away" }, scroller);
    surface({ x: 100, y: 150, w: 500, h: 60 }, { "data-season-surface": "in-view" }, scroller);
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["in-view"]);
    expect(scrollerGroup(scroller)).toEqual(expect.any(String));
  });

  it("re-measures the surfaces it is handed, keeping their ids", () => {
    const box = surface({ x: 0, y: 300, w: 200, h: 40 }, { "data-season-surface": "prompt-box" });
    const [entry] = scanSeasonSurfaces();
    expect(measureSurfaces([entry])).toEqual([{ id: "prompt-box", x: 0, y: 300, width: 200 }]);
    // The same surface moved: the id follows the element, not the geometry.
    box.getBoundingClientRect = () => rectOf({ x: 0, y: 100, w: 200, h: 40 });
    expect(measureSurfaces([entry])).toEqual([{ id: "prompt-box", x: 0, y: 100, width: 200 }]);
    // A box that left the page is dropped instead of being measured at 0,0.
    box.getBoundingClientRect = () => rectOf({ x: 0, y: -80, w: 200, h: 40 });
    expect(measureSurfaces([entry])).toEqual([]);
  });

  it("hides a surface an outer scroller moved behind its header", () => {
    const outer = container("data-radix-scroll-area-viewport", { x: 0, y: 100, w: 800, h: 400 });
    const inner = document.createElement("div");
    inner.setAttribute("data-season-clip", "");
    // Taller than the outer scroller, so only the outer one can hide the row.
    inner.getBoundingClientRect = () => rectOf({ x: 100, y: 50, w: 300, h: 400 });
    outer.appendChild(inner);
    const row = surface({ x: 100, y: 200, w: 300, h: 40 }, { "data-season-surface": "row" }, inner);
    expect(collectSeasonSurfaces().map((s) => s.id)).toEqual(["row"]);

    // The outer scroller scrolled the row up behind its own header: still inside
    // the inner scroller, outside the outer one.
    row.getBoundingClientRect = () => rectOf({ x: 100, y: 80, w: 300, h: 40 });
    expect(collectSeasonSurfaces()).toEqual([]);
  });

  it("only names the scrollers that hold surfaces", () => {
    expect(scrollerGroup(document.createElement("div"))).toBeNull();
    expect(scrollerGroup(window)).toBeNull();
    expect(scrollerGroup(null)).toBeNull();
  });

  it("clamps a box that overflows its scroller horizontally", () => {
    const scroller = container("data-radix-scroll-area-viewport", {
      x: 100,
      y: 100,
      w: 500,
      h: 300,
    });
    surface({ x: 50, y: 150, w: 700, h: 60 }, { "data-season-surface": "wide" }, scroller);
    expect(collectSeasonSurfaces()).toEqual([
      { id: "wide", x: 100, y: 150, width: 500, group: expect.any(String) },
    ]);
  });
});
