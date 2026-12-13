/**
 * The `cadencr.diagram(container, spec)` input, checked and normalized. The
 * spec comes from an agent's script inside a visual, so every field is
 * untrusted: structural mistakes (missing ids, edges to unknown nodes) throw
 * an Error the visual bridge reports to the agent; cosmetic ones (an unknown
 * tone) fall back to the plain look instead of failing the whole diagram.
 * Checked by hand rather than with Zod: this runs inside every visual that
 * loads the diagram, where a schema library would triple the bundle.
 */

import { VISUAL_TONES, type VisualTone } from "../visual-kit-tones";
import { clampText } from "./diagram-text";

export type DiagramDirection = "LR" | "TB";

/** A kit tone, or a theme variable such as `--chart-2`. */
export type ToneRef = { kind: "tone"; tone: VisualTone } | { kind: "var"; name: string };

export interface DiagramNode {
  id: string;
  label: string;
  detail?: string;
  icon?: string;
  tone?: ToneRef;
  group?: string;
  file?: string;
  line?: number;
  highlight: boolean;
}

export interface DiagramEdge {
  key: string;
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: ToneRef;
}

export interface DiagramGroup {
  id: string;
  label: string;
  tone?: ToneRef;
}

export interface DiagramSpec {
  direction: DiagramDirection;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  groups: DiagramGroup[];
}

const CSS_VARIABLE = /^--[\w-]+$/;
/** Past these, a diagram stops being readable in a visual, and layout gets slow. */
export const MAX_NODES = 80;
export const MAX_EDGES = 150;

function fail(message: string): never {
  throw new Error(`cadencr.diagram: ${message}`);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, what: string, max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(`${what} must be an array`);
  if (value.length > max) {
    fail(`${what} lists ${value.length} items; at most ${max} are allowed, split the diagram`);
  }
  return value;
}

/** A non-empty string or number, as text; anything else is absent. */
function text(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Display text (a label or a detail), clamped before anything measures it. */
function shown(value: unknown): string | undefined {
  const found = text(value);
  return found === undefined ? undefined : clampText(found);
}

function requiredId(value: unknown, what: string): string {
  const id = text(value);
  if (id === undefined) fail(`${what} needs an "id" (a non-empty string)`);
  return id;
}

export function parseTone(value: unknown): ToneRef | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (Object.hasOwn(VISUAL_TONES, name)) {
    return { kind: "tone", tone: name as VisualTone };
  }
  return CSS_VARIABLE.test(name) ? { kind: "var", name } : undefined;
}

function parseDirection(value: unknown): DiagramDirection {
  if (value === undefined) return "LR";
  const direction = typeof value === "string" ? value.trim().toUpperCase() : value;
  if (direction === "LR" || direction === "TB") return direction;
  return fail(`direction must be "LR" or "TB", got ${JSON.stringify(value)}`);
}

function parseNode(value: unknown, index: number): DiagramNode {
  const raw = record(value, `nodes[${index}]`);
  const id = requiredId(raw.id, `nodes[${index}]`);
  const line = typeof raw.line === "number" && raw.line > 0 ? Math.floor(raw.line) : undefined;
  return {
    id,
    label: shown(raw.label) ?? clampText(id),
    detail: shown(raw.detail),
    icon: text(raw.icon),
    tone: parseTone(raw.tone),
    group: text(raw.group),
    file: text(raw.file),
    line,
    highlight: raw.highlight === true,
  };
}

function parseGroups(value: unknown): DiagramGroup[] {
  const groups = new Map<string, DiagramGroup>();
  // A drawn group has a member, so more groups than nodes is a mistake.
  list(value, "groups", MAX_NODES).forEach((item, index) => {
    const raw = record(item, `groups[${index}]`);
    const id = requiredId(raw.id, `groups[${index}]`);
    if (groups.has(id)) fail(`two groups share the id "${id}"`);
    groups.set(id, { id, label: shown(raw.label) ?? clampText(id), tone: parseTone(raw.tone) });
  });
  return [...groups.values()];
}

function parseEdges(value: unknown, nodeIds: ReadonlySet<string>): DiagramEdge[] {
  const known = () => [...nodeIds].slice(0, 20).join(", ");
  return list(value, "edges", MAX_EDGES).map((item, index) => {
    const raw = record(item, `edges[${index}]`);
    const from = text(raw.from);
    const to = text(raw.to);
    if (from === undefined || to === undefined) {
      fail(`edges[${index}] needs "from" and "to" node ids`);
    }
    for (const end of [from, to]) {
      if (!nodeIds.has(end)) {
        fail(
          `edges[${index}] (${from} -> ${to}) points to unknown node "${end}". Known nodes: ${known()}`,
        );
      }
    }
    return {
      key: `e${index}`,
      from,
      to,
      label: shown(raw.label),
      dashed: raw.dashed === true,
      tone: parseTone(raw.tone),
    };
  });
}

/** The validated spec; throws an Error that names the faulty field. */
export function parseDiagramSpec(value: unknown): DiagramSpec {
  const raw = record(value, "the spec");
  const nodes = list(raw.nodes, "nodes", MAX_NODES).map(parseNode);
  if (nodes.length === 0) fail("nodes must list at least one node");
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) fail(`two nodes share the id "${node.id}"`);
    nodeIds.add(node.id);
  }
  const groups = parseGroups(raw.groups);
  const groupIds = new Set(groups.map((group) => group.id));
  for (const node of nodes) {
    if (node.group === undefined || groupIds.has(node.group)) continue;
    if (nodeIds.has(node.group))
      fail(`node "${node.id}" uses the node id "${node.group}" as a group`);
    // A group used but not declared is drawn under its own id.
    groupIds.add(node.group);
    groups.push({ id: node.group, label: clampText(node.group) });
  }
  return {
    direction: parseDirection(raw.direction),
    nodes,
    edges: parseEdges(raw.edges, nodeIds),
    groups: groups.filter((group) => nodes.some((node) => node.group === group.id)),
  };
}
