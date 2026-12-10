import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { heapDiff, indexSnapshot, readSnapshot, retainerChains } from "./lib/heap.mjs";

const META = {
  node_fields: ["type", "name", "id", "self_size", "edge_count", "detachedness"],
  node_types: [
    ["hidden", "array", "string", "object", "code", "closure", "regexp", "number", "native"],
  ],
  edge_fields: ["type", "name_or_index", "to_node"],
  edge_types: [["context", "element", "property", "internal", "hidden", "shortcut", "weak"]],
};

/**
 * Writes a snapshot laid out as V8 serializes it. `nodes`: `[type, name,
 * id, size, edges]`; `edges`: `[type, name, to-node index]`, in node order.
 */
function writeSnapshot(dir, file, nodes, edges, strings) {
  const flatNodes = nodes.map((node) => [...node, 0].join(",")).join(",\n");
  const flatEdges = edges.map(([type, name, to]) => [type, name, to * 6].join(",")).join(",\n");
  const text =
    `{"snapshot":{"meta":${JSON.stringify(META)},"node_count":${nodes.length},"edge_count":${edges.length},"trace_function_count":0},\n` +
    `"nodes":[${flatNodes}],\n"edges":[${flatEdges}],\n"trace_function_infos":[],\n"trace_tree":[],\n` +
    `"samples":[],\n"locations":[],\n"strings":[${strings.map((s) => JSON.stringify(s)).join(",\n")}]}`;
  const out = path.join(dir, file);
  writeFileSync(out, text);
  return out;
}

const STRINGS = [
  "<dummy>",
  "(GC roots)",
  "Store",
  "Transcript",
  "cache",
  "items",
  "line\nbreak",
  'a "quoted" word',
  "ends with a backslash \\",
];
// root -> Store -cache-> Transcript(s); the end snapshot has two more Transcripts.
const start = [
  [3, 1, 1, 0, 1],
  [3, 2, 3, 100, 1],
  [3, 3, 5, 1_000, 0],
];
const end = [
  ...start.slice(0, 1),
  [3, 2, 3, 100, 3],
  start[2],
  [3, 3, 7, 2_000, 0],
  [3, 3, 9, 4_000, 0],
];

test("readSnapshot parses meta, number arrays and strings with escapes", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "heap-test-"));
  try {
    const file = writeSnapshot(
      dir,
      "a.heapsnapshot",
      start,
      [
        [2, 2, 1],
        [2, 4, 2],
      ],
      STRINGS,
    );
    const snap = readSnapshot(file);
    assert.equal(snap.nodes.length, 18);
    assert.deepEqual([...snap.edges], [2, 2, 6, 2, 4, 12]);
    assert.deepEqual(snap.strings, STRINGS);
    const view = indexSnapshot(snap);
    assert.equal(view.className(2), "Transcript");
    assert.equal(view.id(2), 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("heapDiff lists the growth by class and the retainer chains of what grew", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "heap-test-"));
  try {
    const a = writeSnapshot(
      dir,
      "a.heapsnapshot",
      start,
      [
        [2, 2, 1],
        [2, 4, 2],
      ],
      STRINGS,
    );
    const edgesEnd = [
      [2, 2, 1],
      [1, 0, 2],
      [1, 1, 3],
      [6, 5, 4],
    ];
    const b = writeSnapshot(dir, "b.heapsnapshot", end, edgesEnd, STRINGS);
    const text = heapDiff(a, b);
    assert.match(text, /0\.01 MB +2 {2}Transcript/);
    assert.match(text, /## Retainers of Transcript \(end snapshot\)/);
    assert.doesNotMatch(text, /## Retainers of Store/);
    // The weak edge to the last Transcript is no retainer: one chain through Store's element 1.
    assert.match(text, / {4}1 {2}Store\.\[1\] <- \(GC roots\)\.Store/);
    const snap = readSnapshot(b);
    const chains = retainerChains(snap, indexSnapshot(snap), "Transcript");
    assert.deepEqual(
      chains.map((row) => row.count),
      [1, 1, 1],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readSnapshot rejects a truncated snapshot instead of hanging", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "heap-test-"));
  try {
    const file = writeSnapshot(
      dir,
      "a.heapsnapshot",
      start,
      [
        [2, 2, 1],
        [2, 4, 2],
      ],
      STRINGS,
    );
    const text = readFileSync(file, "utf8");
    // Cut inside the last string, as a write that ran out of disk would.
    writeFileSync(file, text.slice(0, text.lastIndexOf("backslash")));
    assert.throws(() => readSnapshot(file), /truncated/);
    writeFileSync(file, '{"something":"else"}');
    assert.throws(() => readSnapshot(file), /does not start like a V8 heap snapshot/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
