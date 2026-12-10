// Compares two V8 heap snapshots (.heapsnapshot, as CDP writes them) of the
// same renderer: what grew by constructor, and the retainer chains that keep
// the objects of the classes that grew most alive in the later one. Object
// ids are not compared: the bench disables HeapProfiler between snapshots,
// which restarts them. Snapshots of a big renderer pass the size a single
// JS string can hold, so the number arrays are parsed straight from the bytes
// (up to the 2 GiB a Buffer read allows).
import { readFileSync } from "node:fs";

const MB = 1024 * 1024;

/** Parses the unsigned integers of the JSON array that starts after `key` in `buf`. */
function intArray(buf, key) {
  const start = buf.indexOf(key);
  if (start < 0) throw new Error(`no ${key} in the snapshot`);
  // Every field fits 32 bits (ids, sizes, string and node indexes); half the memory of doubles.
  let out = new Uint32Array(1 << 20);
  let length = 0;
  let value = 0;
  let inNumber = false;
  for (let index = start + key.length; index < buf.length; index += 1) {
    const byte = buf[index];
    if (byte >= 48 && byte <= 57) {
      value = value * 10 + (byte - 48);
      inNumber = true;
      continue;
    }
    if (inNumber) {
      if (length === out.length) {
        const bigger = new Uint32Array(out.length * 2);
        bigger.set(out);
        out = bigger;
      }
      out[length] = value;
      length += 1;
      value = 0;
      inNumber = false;
    }
    if (byte === 93) return out.slice(0, length); // ], without pinning the spare capacity
  }
  throw new Error(`unterminated ${key}`);
}

/** The JSON array of strings that starts after `"strings":`, read one string token at a time. */
function stringArray(buf) {
  const key = Buffer.from('"strings":[');
  const at = buf.indexOf(key);
  if (at < 0) throw new Error('no "strings":[ in the snapshot');
  let index = at + key.length;
  const strings = [];
  while (index < buf.length) {
    const byte = buf[index];
    if (byte === 93) return strings; // ]
    if (byte !== 34) {
      index += 1; // a comma or whitespace between strings
      continue;
    }
    let end = index + 1;
    while (end < buf.length && buf[end] !== 34) end += buf[end] === 92 ? 2 : 1;
    if (end >= buf.length) throw new Error("unterminated string: the snapshot is truncated");
    strings.push(JSON.parse(buf.toString("utf8", index, end + 1)));
    index = end + 1;
  }
  throw new Error("unterminated strings array");
}

/** A parsed snapshot: `{ fields, edgeFields, nodeTypes, edgeTypes, nodes, edges, strings }`. */
export function readSnapshot(file) {
  const buf = readFileSync(file);
  const head = buf.toString("utf8", 0, Math.min(buf.length, 64 * 1024));
  const metaEnd =
    head.indexOf(',"nodes":[') >= 0 ? head.indexOf(',"nodes":[') : head.indexOf(',\n"nodes":[');
  if (metaEnd < 0) throw new Error(`${file} does not start like a V8 heap snapshot`);
  const { snapshot } = JSON.parse(`${head.slice(0, metaEnd)}}`);
  const meta = snapshot.meta;
  return {
    fields: meta.node_fields,
    edgeFields: meta.edge_fields,
    nodeTypes: meta.node_types[0],
    edgeTypes: meta.edge_types[0],
    nodes: intArray(buf, Buffer.from('"nodes":[')),
    edges: intArray(buf, Buffer.from('"edges":[')),
    strings: stringArray(buf),
  };
}

/** Per-node accessors over the flat arrays of `snap`. */
export function indexSnapshot(snap) {
  const width = snap.fields.length;
  const field = (name) => snap.fields.indexOf(name);
  const [TYPE, NAME, ID, SIZE, EDGES] = ["type", "name", "id", "self_size", "edge_count"].map(
    field,
  );
  const count = snap.nodes.length / width;
  const firstEdge = new Float64Array(count + 1);
  for (let node = 0; node < count; node += 1)
    firstEdge[node + 1] = firstEdge[node] + snap.nodes[node * width + EDGES];
  const type = (node) => snap.nodeTypes[snap.nodes[node * width + TYPE]];
  const rawName = (node) => snap.strings[snap.nodes[node * width + NAME]];
  // Objects group by constructor; strings, code and arrays by their type.
  const className = (node) => {
    const kind = type(node);
    if (kind === "object" || kind === "native" || kind === "closure") return rawName(node);
    return `(${kind})`;
  };
  return {
    count,
    type,
    className,
    id: (node) => snap.nodes[node * width + ID],
    size: (node) => snap.nodes[node * width + SIZE],
    firstEdge,
  };
}

/** `{ class: { count, bytes } }` of every node, or of the nodes `keep(node)` accepts. */
export function byClass(view, keep = () => true) {
  const out = new Map();
  for (let node = 0; node < view.count; node += 1) {
    if (!keep(node)) continue;
    const name = view.className(node);
    const entry = out.get(name) ?? { count: 0, bytes: 0 };
    entry.count += 1;
    entry.bytes += view.size(node);
    out.set(name, entry);
  }
  return out;
}

/** Classes sorted by growth of their self size from `before` to `after`. */
export function growth(before, after, top = 30) {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .map((name) => {
      const a = before.get(name) ?? { count: 0, bytes: 0 };
      const b = after.get(name) ?? { count: 0, bytes: 0 };
      return { name, count: b.count - a.count, mb: (b.bytes - a.bytes) / MB, total: b.count };
    })
    .sort((left, right) => right.mb - left.mb)
    .slice(0, top);
}

/**
 * The strong retainers of every node, as typed arrays (CSR): the retainers of
 * `node` are `from[i]`, through edge `edge[i]`, for i in `[first[node], first[node + 1])`.
 */
function retainersOf(snap, view) {
  const width = snap.edgeFields.length;
  const [TYPE, NAME, TO] = ["type", "name_or_index", "to_node"].map((name) =>
    snap.edgeFields.indexOf(name),
  );
  const nodeWidth = snap.fields.length;
  const strong = (edge) => {
    const kind = snap.edgeTypes[snap.edges[edge * width + TYPE]];
    return kind !== "weak" && kind !== "shortcut";
  };
  const first = new Uint32Array(view.count + 1);
  const total = snap.edges.length / width;
  for (let edge = 0; edge < total; edge += 1)
    if (strong(edge)) first[snap.edges[edge * width + TO] / nodeWidth + 1] += 1;
  for (let node = 0; node < view.count; node += 1) first[node + 1] += first[node];
  const fill = first.slice(0, view.count);
  const from = new Uint32Array(first[view.count]);
  const via = new Uint32Array(first[view.count]);
  for (let node = 0; node < view.count; node += 1) {
    for (let edge = view.firstEdge[node]; edge < view.firstEdge[node + 1]; edge += 1) {
      if (!strong(edge)) continue;
      const target = snap.edges[edge * width + TO] / nodeWidth;
      from[fill[target]] = node;
      via[fill[target]] = edge;
      fill[target] += 1;
    }
  }
  const label = (edge) => {
    const kind = snap.edgeTypes[snap.edges[edge * width + TYPE]];
    const raw = snap.edges[edge * width + NAME];
    return kind === "element" || kind === "hidden" ? `[${raw}]` : snap.strings[raw];
  };
  return { first, from, via, label };
}

/** The retainer chain of `node`, `depth` steps up, each step `Class.edge`. */
function chainOf(view, retainers, node, depth) {
  const { first, from, via, label } = retainers;
  const chain = [];
  const visited = new Set([node]);
  let cursor = node;
  for (let step = 0; step < depth; step += 1) {
    let next = -1;
    for (let i = first[cursor]; i < first[cursor + 1] && next < 0; i += 1)
      if (!visited.has(from[i])) next = i;
    if (next < 0) break;
    chain.push(`${view.className(from[next])}.${label(via[next])}`);
    visited.add(from[next]);
    cursor = from[next];
  }
  return chain.join(" <- ");
}

/**
 * The most common retainer chains of the nodes of class `name`, from up to
 * `sample` of them spread evenly over the snapshot (its first nodes are V8's
 * own roots, not what the app allocated).
 */
export function retainerChains(
  snap,
  view,
  name,
  { depth = 6, sample = 400, retainers = retainersOf(snap, view) } = {},
) {
  const nodes = [];
  for (let node = 0; node < view.count; node += 1)
    if (view.className(node) === name) nodes.push(node);
  const stride = Math.max(1, Math.ceil(nodes.length / sample));
  const counts = new Map();
  for (let index = 0; index < nodes.length; index += stride) {
    const key = chainOf(view, retainers, nodes[index], depth);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 5)
    .map(([chain, count]) => ({ count, chain }));
}

/** The text report of `bench.mjs heapdiff <start> <end>`. */
export function heapDiff(startFile, endFile, { top = 25, chains = 6 } = {}) {
  const total = (view) => {
    let bytes = 0;
    for (let node = 0; node < view.count; node += 1) bytes += view.size(node);
    return bytes / MB;
  };
  // What the diff needs from the start snapshot, read before the end one so it can be freed first.
  const before = (() => {
    const view = indexSnapshot(readSnapshot(startFile));
    return { classes: byClass(view), count: view.count, mb: total(view) };
  })();
  const end = readSnapshot(endFile);
  const endView = indexSnapshot(end);
  const grew = growth(before.classes, byClass(endView), top);
  const row = (entry) =>
    `${entry.mb.toFixed(2).padStart(9)} MB ${String(entry.count).padStart(8)}  ${entry.name}`;
  const lines = [
    `start: ${before.count} nodes, ${before.mb.toFixed(1)} MB; end: ${endView.count} nodes, ${total(endView).toFixed(1)} MB`,
    "",
    "## Growth by class (end - start)",
    ...grew.map(row),
  ];
  const retainers = retainersOf(end, endView);
  for (const entry of grew.filter((item) => item.mb > 0).slice(0, chains)) {
    lines.push("", `## Retainers of ${entry.name} (end snapshot)`);
    for (const { count, chain } of retainerChains(end, endView, entry.name, { retainers }))
      lines.push(`${String(count).padStart(5)}  ${chain}`);
  }
  return lines.join("\n");
}
