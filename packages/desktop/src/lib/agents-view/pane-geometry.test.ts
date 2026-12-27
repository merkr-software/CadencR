import { describe, expect, it } from "vitest";
import {
  computeMap,
  computeStrip,
  dragColumnGutter,
  dragRowGutter,
  mapFrame,
  neighbourOf,
  PANE_GAP,
  panesNear,
  panesOutOfView,
  paneSpan,
  scrollTargetFor,
  type StripInput,
} from "./pane-geometry";

function strip(count: number, overrides: Partial<StripInput> = {}) {
  return computeStrip({
    ids: Array.from({ length: count }, (_, index) => index + 1),
    width: 1200,
    height: 800,
    layout: "grid",
    columns: 3,
    leadId: null,
    widths: {},
    splits: {},
    ...overrides,
  });
}

const right = (pane: { left: number; width: number }) => pane.left + pane.width;

describe("computeStrip", () => {
  it("shows six panes at once in the default grid, whole and without scrolling", () => {
    const geometry = strip(6);
    expect(geometry.columns.map((column) => column.ids)).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
    expect(geometry.contentWidth).toBe(1200);
    for (const pane of geometry.panes) {
      expect(pane.top + pane.height).toBeLessThanOrEqual(800 - PANE_GAP + 0.001);
      expect(right(pane)).toBeLessThanOrEqual(1200 - PANE_GAP + 0.001);
    }
  });

  it("adds columns to the right past six panes, and never changes the first ones", () => {
    const six = strip(6);
    const nine = strip(9);
    expect(nine.panes.slice(0, 6)).toEqual(six.panes);
    expect(nine.columns).toHaveLength(5);
    expect(nine.contentWidth).toBeGreaterThan(1200);
  });

  it("gives a lone last pane its column's full height", () => {
    const last = strip(5).panes.at(-1);
    expect(last).toMatchObject({ id: 5, top: PANE_GAP, height: 800 - 2 * PANE_GAP });
  });

  it("keeps one row when the agents fit side by side, in columns, or in a low window", () => {
    expect(strip(3).columns.map((column) => column.ids.length)).toEqual([1, 1, 1]);
    expect(strip(6, { layout: "columns" }).columns).toHaveLength(6);
    expect(strip(6, { height: 400 }).columns).toHaveLength(6);
  });

  it("drops columns in a narrow window instead of squeezing panes", () => {
    const geometry = strip(6, { width: 700 });
    expect(geometry.baseWidth).toBeGreaterThanOrEqual(300);
    expect(geometry.contentWidth).toBeGreaterThan(700);
  });

  it("keeps a lead pane in place with the others three high beside it", () => {
    const geometry = strip(8, { layout: "lead", leadId: 4 });
    expect(geometry.lead?.id).toBe(4);
    expect(geometry.columns.map((column) => column.ids)).toEqual([[1, 2, 3], [5, 6, 7], [8]]);
    expect(paneSpan(geometry, 4, 500)).toEqual(paneSpan(geometry, 4, 0));
  });

  it("falls back to the first agent when the lead has left, and to a grid when there is no room", () => {
    expect(strip(3, { layout: "lead", leadId: 99 }).lead?.id).toBe(1);
    expect(strip(3, { layout: "lead", width: 600 }).lead).toBeNull();
    expect(strip(1, { layout: "lead" }).lead).toBeNull();
  });

  it("puts every pane on whole pixels and keeps the gaps, at any window size", () => {
    for (const layout of ["grid", "columns", "lead"] as const) {
      for (const [width, height] of [
        [935, 719],
        [1201, 801],
        [1333, 702],
      ]) {
        const geometry = strip(8, { width, height, layout, widths: { 1: 1.13, 3: 0.9 } });
        for (const { left, top, width, height } of geometry.panes) {
          expect([left, top, width, height].every(Number.isInteger)).toBe(true);
        }
        geometry.columns.slice(1).forEach((column, index) => {
          expect(column.left - right(geometry.columns[index])).toBe(PANE_GAP);
          const [upper, lower] = geometry.panes.filter(({ id }) => column.ids.includes(id));
          if (lower) expect(lower.top - (upper.top + upper.height)).toBe(PANE_GAP);
        });
      }
    }
  });

  it("starts the others past the lead's margin, with room for the active ring", () => {
    const geometry = strip(4, { layout: "lead" });
    const lead = geometry.panes[0];
    expect(geometry.panes[1].left).toBeGreaterThan(right(lead) + PANE_GAP);
    expect(geometry.panes[1].left).toBe(geometry.start);
  });

  it("lays out nothing for no agent", () => {
    expect(strip(0)).toMatchObject({ panes: [], columns: [], contentWidth: 1200 });
  });
});

describe("sizes the user dragged", () => {
  it("moves width from one column to its neighbour and leaves the rest alone", () => {
    const geometry = strip(6);
    const resized = strip(6, { widths: dragColumnGutter(geometry, 0, 100) });
    expect(resized.columns[0].width).toBeCloseTo(geometry.columns[0].width + 100);
    expect(resized.columns[1].width).toBeCloseTo(geometry.columns[1].width - 100);
    expect(resized.columns[2]).toEqual(geometry.columns[2]);
  });

  it("fills the page with those left once a resized neighbour has gone", () => {
    const widths = dragColumnGutter(strip(2), 0, 300);
    const alone = strip(1, { widths });
    expect(alone.contentWidth).toBe(1200);
    expect(alone.columns[0].width).toBeCloseTo(1200 - 2 * PANE_GAP);
    const other = strip(2, { ids: [1, 3], widths });
    expect(other.contentWidth).toBeCloseTo(1200);
    expect(other.columns[0].width).toBeGreaterThan(other.columns[1].width);
  });

  it("stops at the narrowest readable width", () => {
    const resized = strip(6, { widths: dragColumnGutter(strip(6), 0, 5000) });
    expect(resized.columns[1].width).toBeCloseTo(240);
  });

  it("follows the agent when it changes place", () => {
    const widths = dragColumnGutter(strip(6, { layout: "columns" }), 0, 100);
    const moved = strip(6, { layout: "columns", ids: [3, 2, 1, 4, 5, 6], widths });
    expect(moved.columns[2].width).toBeGreaterThan(moved.columns[0].width);
  });

  it("shares a column's height, within reason", () => {
    const geometry = strip(6);
    const resized = strip(6, { splits: dragRowGutter(geometry, 1, 80) });
    expect(resized.panes[2].height).toBeCloseTo(geometry.panes[2].height + 80);
    expect(resized.panes[3].height).toBeCloseTo(geometry.panes[3].height - 80);
    expect(dragRowGutter(geometry, 1, 5000)).toEqual({ 3: 0.75 });
  });
});

describe("reading the strip while it scrolls", () => {
  it("scrolls just enough to show a pane whole, and not when it already is", () => {
    const geometry = strip(10);
    expect(scrollTargetFor(geometry, 1, 0)).toBeNull();
    const target = scrollTargetFor(geometry, 10, 0);
    expect(target).toBeGreaterThan(0);
    expect(scrollTargetFor(geometry, 10, target ?? 0)).toBeNull();
    expect(scrollTargetFor(geometry, 1, target ?? 0)).toBe(0);
    expect(scrollTargetFor(geometry, 99, 0)).toBeNull();
  });

  it("reveals a pane from where a column starts, which is where the strip snaps", () => {
    const geometry = strip(10, { widths: { 1: 1.3 } });
    const starts = geometry.columns.map((column) => column.left - geometry.start);
    const target = scrollTargetFor(geometry, 5, 0);
    expect(starts).toContain(target);
    expect(scrollTargetFor(geometry, 5, target ?? 0)).toBeNull();
  });

  it("mounts what is in view and close to it only", () => {
    const geometry = strip(40);
    const near = panesNear(geometry, 0, 600);
    expect(near).toContain(6);
    expect(near.length).toBeLessThan(12);
  });

  it("names the panes out of view on each side", () => {
    const geometry = strip(12);
    const end = geometry.contentWidth - geometry.width;
    expect(panesOutOfView(geometry, [2, 11], 0)).toEqual({ left: [], right: [11] });
    expect(panesOutOfView(geometry, [2, 11], end)).toEqual({ left: [2], right: [] });
  });

  it("walks to the neighbour, from and to the lead", () => {
    const geometry = strip(6);
    expect(neighbourOf(geometry, 1, "right")).toBe(3);
    expect(neighbourOf(geometry, 1, "down")).toBe(2);
    expect(neighbourOf(geometry, 1, "left")).toBeNull();
    expect(neighbourOf(geometry, null, "right")).toBe(1);
    const scene = strip(6, { layout: "lead", leadId: 1 });
    expect(neighbourOf(scene, 1, "right")).toBe(2);
    expect(neighbourOf(scene, 3, "left")).toBe(1);
    // A shorter last column: the closest row answers.
    expect(neighbourOf(strip(5), 4, "right")).toBe(5);
  });
});

describe("the map", () => {
  it("holds one cell per pane and frames what the viewport shows", () => {
    const geometry = strip(12);
    const map = computeMap(geometry, 26, 250);
    expect(map.cells.map((cell) => cell.id)).toEqual(geometry.panes.map((pane) => pane.id));
    const end = geometry.contentWidth - geometry.width;
    const first = mapFrame(geometry, map, 0);
    const last = mapFrame(geometry, map, end);
    expect(first?.left).toBe(0);
    expect((last?.left ?? 0) + (last?.width ?? 0)).toBeCloseTo(map.width, 0);
  });

  it("has no frame when everything is in view, and stays within its width", () => {
    const small = strip(6);
    expect(mapFrame(small, computeMap(small, 26, 250), 0)).toBeNull();
    expect(computeMap(strip(60), 26, 250).width).toBeLessThanOrEqual(251);
  });
});
