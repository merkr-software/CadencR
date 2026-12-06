import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import { MAX_RENDERED_ELEMENTS, renderedElementCount } from "@/lib/generative-ui/spec-budget";

/** A table of `rows` whose cells repeat over `cells`, the inner repeat item-relative or not. */
function grid(inner: string | { $item: string }): Spec {
  return {
    root: "table",
    elements: {
      table: { type: "Stack", props: {}, repeat: { statePath: "/rows" }, children: ["row"] },
      row: { type: "Stack", props: {}, repeat: { statePath: inner }, children: ["cell"] },
      cell: { type: "Text", props: { text: "x" }, children: [] },
    },
  };
}

describe("renderedElementCount", () => {
  it("counts each item and its children once per item", () => {
    const state = { rows: [{ cells: [1, 2, 3] }, { cells: [4] }], cells: [1, 2] };
    // table + per row item (item + row + 2 per cell): (1 + 1 + 6) + (1 + 1 + 2)
    expect(renderedElementCount(grid({ $item: "cells" }), state)).toBe(13);
    // An absolute inner path repeats the same array under every row: 1 + 2 × (1 + 1 + 4).
    expect(renderedElementCount(grid("/cells"), state)).toBe(13);
    expect(renderedElementCount(grid("/missing"), state)).toBe(5);
  });

  it("stays bounded on a spec whose elements loop back on themselves", () => {
    const spec: Spec = {
      root: "a",
      elements: {
        a: { type: "Stack", props: {}, children: ["b", "b"] },
        b: { type: "Stack", props: {}, children: ["a"] },
      },
    };
    expect(renderedElementCount(spec, {})).toBe(MAX_RENDERED_ELEMENTS + 1);
  });

  it("counts items even when the repeat draws no children", () => {
    const spec: Spec = {
      root: "outer",
      elements: {
        outer: { type: "Stack", props: {}, repeat: { statePath: "/a" }, children: ["inner"] },
        inner: { type: "Stack", props: {}, repeat: { statePath: "/big" }, children: [] },
      },
    };
    const state = { a: [1, 2, 3], big: Array.from({ length: 100_000 }, (_, index) => index) };
    expect(renderedElementCount(spec, state)).toBe(MAX_RENDERED_ELEMENTS + 1);
  });

  it("stops past the limit when nested repeats multiply", () => {
    const thousand = Array.from({ length: 1_000 }, (_, index) => index);
    const count = renderedElementCount(grid("/cells"), { rows: thousand, cells: thousand });
    expect(count).toBe(MAX_RENDERED_ELEMENTS + 1);
  });
});
