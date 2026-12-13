import { beforeEach, describe, expect, it, vi } from "vitest";

const dagreRuns = vi.hoisted(() => ({ count: 0 }));

vi.mock("@dagrejs/dagre", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dagrejs/dagre")>();
  return {
    ...actual,
    layout: (...args: Parameters<typeof actual.layout>) => {
      dagreRuns.count += 1;
      return actual.layout(...args);
    },
  };
});

const { createLayouter } = await import("./diagram-layout");
const { parseDiagramSpec } = await import("./diagram-spec");

const OPTIONS = {
  measure: (text: string, style: { size: number }) => text.length * style.size * 0.56,
  fontFamily: "sans-serif",
  monoFamily: "monospace",
  hasIcon: () => false,
};

function chain(count: number) {
  const ids = Array.from({ length: count }, (_, index) => `n${index}`);
  return parseDiagramSpec({
    nodes: ids.map((id) => ({ id, label: `Step ${id}` })),
    edges: ids.slice(1).map((id, index) => ({ from: ids[index], to: id })),
  });
}

describe("createLayouter", () => {
  beforeEach(() => {
    dagreRuns.count = 0;
  });

  it("lays out each card size once and only chooses again on a width change", () => {
    const layout = createLayouter(chain(5), OPTIONS);
    const wide = layout(4000);
    // The first attempt fits: both rankers, nothing more.
    expect(dagreRuns.count).toBe(2);
    const narrow = layout(100);
    // Nothing fits: every card size in both directions (3 LR + 5 TB), both rankers.
    expect(dagreRuns.count).toBe(16);
    expect(narrow.direction).toBe("TB");
    expect(layout(4000)).toBe(wide);
    expect(layout(100)).toBe(narrow);
    expect(layout(300)).toBeDefined();
    expect(dagreRuns.count).toBe(16);
  });

  it("runs one ranker past 30 nodes", () => {
    createLayouter(chain(31), OPTIONS)(100_000);
    expect(dagreRuns.count).toBe(1);
  });

  it("keeps the text height on each laid-out card", () => {
    const spec = parseDiagramSpec({ nodes: [{ id: "a", label: "Alpha", detail: "first" }] });
    const [node] = createLayouter(spec, OPTIONS)(1000).nodes;
    // One 17px title line, the 2px gap, one 15px detail line.
    expect(node?.textHeight).toBe(34);
  });
});
