import { describe, expect, it } from "vitest";
import { MAX_EDGES, MAX_NODES, parseDiagramSpec, parseTone } from "./diagram-spec";

const NODES = [{ id: "a" }, { id: "b", label: "Bee" }];

describe("parseDiagramSpec", () => {
  it("normalizes nodes, edges and defaults", () => {
    const spec = parseDiagramSpec({
      nodes: [
        { id: "a", label: " Alpha ", detail: "", icon: "server", tone: "success", highlight: true },
        { id: 7, file: "src/a.ts", line: 12.7 },
      ],
      edges: [{ from: "a", to: 7, label: "calls", dashed: true, tone: "--chart-2" }],
    });
    expect(spec.direction).toBe("LR");
    expect(spec.nodes).toEqual([
      {
        id: "a",
        label: "Alpha",
        detail: undefined,
        icon: "server",
        tone: { kind: "tone", tone: "success" },
        group: undefined,
        file: undefined,
        line: undefined,
        highlight: true,
      },
      {
        id: "7",
        label: "7",
        detail: undefined,
        icon: undefined,
        tone: undefined,
        group: undefined,
        file: "src/a.ts",
        line: 12,
        highlight: false,
      },
    ]);
    expect(spec.edges).toEqual([
      {
        key: "e0",
        from: "a",
        to: "7",
        label: "calls",
        dashed: true,
        tone: { kind: "var", name: "--chart-2" },
      },
    ]);
  });

  it("accepts TB in any case and rejects other directions", () => {
    expect(parseDiagramSpec({ nodes: NODES, direction: "tb" }).direction).toBe("TB");
    expect(() => parseDiagramSpec({ nodes: NODES, direction: "RL" })).toThrow(
      'cadencr.diagram: direction must be "LR" or "TB", got "RL"',
    );
  });

  it("names edges that point to unknown nodes", () => {
    expect(() => parseDiagramSpec({ nodes: NODES, edges: [{ from: "a", to: "c" }] })).toThrow(
      'cadencr.diagram: edges[0] (a -> c) points to unknown node "c". Known nodes: a, b',
    );
    expect(() => parseDiagramSpec({ nodes: NODES, edges: [{ from: "a" }] })).toThrow(
      'edges[0] needs "from" and "to"',
    );
  });

  it("rejects structural mistakes with the faulty field", () => {
    expect(() => parseDiagramSpec(null)).toThrow("the spec must be an object");
    expect(() => parseDiagramSpec({ nodes: [] })).toThrow("at least one node");
    expect(() => parseDiagramSpec({ nodes: "a" })).toThrow("nodes must be an array");
    expect(() => parseDiagramSpec({ nodes: [{ label: "x" }] })).toThrow('nodes[0] needs an "id"');
    expect(() => parseDiagramSpec({ nodes: [{ id: "a" }, { id: "a" }] })).toThrow(
      'two nodes share the id "a"',
    );
    expect(() => parseDiagramSpec({ nodes: [{ id: "a", group: "b" }, { id: "b" }] })).toThrow(
      'node "a" uses the node id "b" as a group',
    );
  });

  it("caps the graph's size and clamps the text it measures", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `n${index}` }));
    expect(() => parseDiagramSpec({ nodes: ids(MAX_NODES + 1) })).toThrow(
      `cadencr.diagram: nodes lists ${MAX_NODES + 1} items; at most ${MAX_NODES} are allowed`,
    );
    const edges = Array.from({ length: MAX_EDGES + 1 }, () => ({ from: "a", to: "b" }));
    expect(() => parseDiagramSpec({ nodes: NODES, edges })).toThrow(
      `edges lists ${MAX_EDGES + 1} items; at most ${MAX_EDGES} are allowed`,
    );
    const long = "word ".repeat(10_000);
    const spec = parseDiagramSpec({
      nodes: [{ id: "a", label: long, detail: long }, { id: "x".repeat(1000) }],
      edges: [{ from: "a", to: "a", label: long }],
    });
    for (const text of [spec.nodes[0]?.label, spec.nodes[0]?.detail, spec.edges[0]?.label]) {
      expect(text).toHaveLength(201);
      expect(text?.endsWith("…")).toBe(true);
    }
    expect(spec.nodes[1]?.id).toHaveLength(1000);
    expect(spec.nodes[1]?.label).toHaveLength(201);
  });

  it("keeps declared groups that have members and draws undeclared ones under their id", () => {
    const spec = parseDiagramSpec({
      nodes: [
        { id: "a", group: "svc" },
        { id: "b", group: "db" },
      ],
      groups: [
        { id: "svc", label: "Service", tone: "info" },
        { id: "empty", label: "Nobody" },
      ],
    });
    expect(spec.groups).toEqual([
      { id: "svc", label: "Service", tone: { kind: "tone", tone: "info" } },
      { id: "db", label: "db" },
    ]);
  });
});

describe("parseTone", () => {
  it("knows the kit tones and theme variables, and ignores anything else", () => {
    expect(parseTone("danger")).toEqual({ kind: "tone", tone: "danger" });
    expect(parseTone("--acc-pink")).toEqual({ kind: "var", name: "--acc-pink" });
    expect(parseTone("red")).toBeUndefined();
    expect(parseTone("--x; color: red")).toBeUndefined();
    expect(parseTone(3)).toBeUndefined();
  });
});
