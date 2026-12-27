import { describe, expect, it } from "vitest";
import {
  followKey,
  lacksRows,
  needsRefill,
  nextRange,
  RowHeights,
  rowsInRange,
  trimmedRange,
  type RowRange,
} from "./row-range";

const rows = (count: number, prefix = "r"): { key: string }[] =>
  Array.from({ length: count }, (_, index) => ({ key: `${prefix}${index}` }));
const heights = () => new RowHeights<{ key: string }>(() => 100);

describe("rowsInRange", () => {
  it("counts from the end, and leaves the room of the others on each side", () => {
    expect(rowsInRange(rows(10), heights(), { near: 0, far: 250 })).toEqual({
      start: 7,
      end: 10,
      above: 700,
      below: 0,
    });
    expect(rowsInRange(rows(10), heights(), { near: 350, far: 500 })).toEqual({
      start: 5,
      end: 7,
      above: 500,
      below: 300,
    });
  });

  it("uses measured heights over estimates", () => {
    const measured = heights();
    measured.set("r9", 1000);
    expect(rowsInRange(rows(10), measured, { near: 0, far: 250 })).toMatchObject({ start: 9 });
  });

  it("mounts a row even when the range covers none, so there is something to measure", () => {
    expect(rowsInRange(rows(3), heights(), { near: 5000, far: 6000 })).toMatchObject({
      start: 0,
      end: 1,
    });
    expect(rowsInRange([], heights(), { near: 0, far: 500 })).toMatchObject({ start: 0, end: 0 });
  });

  it("stops at `first`, whatever the range asks for", () => {
    expect(rowsInRange(rows(10), heights(), { near: 0, far: 5000 }, 8)).toEqual({
      start: 8,
      end: 10,
      above: 800,
      below: 0,
    });
  });
});

describe("followKey", () => {
  const range: RowRange = { near: 200, far: 500, key: "r5", keyDistance: 400, sinceGap: false };

  it("moves with its row when rows land under it", () => {
    const grown = [...rows(10), ...rows(3, "new")];
    expect(followKey(range, grown, heights())).toEqual({
      ...range,
      near: 500,
      far: 800,
      keyDistance: 700,
    });
  });

  it("stays, as the same object, when rows land above it", () => {
    expect(followKey(range, [...rows(40, "older"), ...rows(10)], heights())).toBe(range);
  });

  it("stays when its row is gone", () => {
    expect(followKey(range, rows(4), heights())).toBe(range);
  });
});

describe("nextRange", () => {
  const view = { near: 2000, far: 2600, total: 20_000 };

  it("covers a view that lacks rows at once", () => {
    const far = { near: 0, far: 900 };
    expect(lacksRows(far, view)).toBe(true);
    const next = nextRange(far, view);
    expect(lacksRows(next, view)).toBe(false);
  });

  it("otherwise mounts a step at a time, until there is enough past both edges", () => {
    let range = { near: 1900, far: 2700 };
    const steps: number[] = [];
    while (needsRefill(range, view)) {
      const next = nextRange(range, view);
      steps.push(range.near - next.near, next.far - range.far);
      range = next;
    }
    expect(steps.length).toBeGreaterThan(2);
    // Never more than half a view past an edge in one commit.
    expect(Math.max(...steps)).toBeLessThanOrEqual(300);
  });

  it("lets go of rows far behind", () => {
    const next = nextRange({ near: 0, far: 9300 }, { near: 9000, far: 9600, total: 20_000 });
    expect(next.near).toBe(9000 - 3 * 600);
  });

  it("mounts none of the rows a jump or a fling went past", () => {
    const next = nextRange({ near: 0, far: 3500 }, { near: 9000, far: 9600, total: 20_000 });
    expect(next).toEqual({ near: 8700, far: 9900 });
  });

  it("asks for nothing past the ends of the transcript", () => {
    const whole = { near: 0, far: 400 };
    const short = { near: -40, far: 560, total: 400 };
    expect(lacksRows(whole, short)).toBe(false);
    expect(needsRefill(whole, short)).toBe(false);
  });
});

describe("trimmedRange", () => {
  it("keeps a view and a half of rows past each edge of a view at rest", () => {
    const view = { near: 2000, far: 2600, total: 20_000 };
    expect(trimmedRange({ near: 0, far: 9000 }, view)).toEqual({ near: 1100, far: 3500 });
    expect(trimmedRange({ near: 1900, far: 2700 }, view)).toEqual({ near: 1900, far: 2700 });
  });
});
