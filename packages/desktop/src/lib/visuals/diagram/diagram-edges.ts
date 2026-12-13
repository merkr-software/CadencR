import type { Point } from "@dagrejs/dagre";

import type { DiagramDirection } from "./diagram-spec";
import type { DiagramLayout, LaidEdge, LaidNode } from "./diagram-layout";
import { center, round, type Box } from "./diagram-shared";

/** How an edge is drawn: its curve, its arrowhead polygon. */
export interface EdgeGeometry {
  d: string;
  arrow: string;
}

const ARROW_LENGTH = 7;
const ARROW_HALF_WIDTH = 3.75;
const PORT_SPACING = 10;
const CLEARANCE = 3;

/** The flow axis ("main") and the axis across it, for either direction. */
interface Axes {
  main: (p: Point) => number;
  cross: (p: Point) => number;
  point: (main: number, cross: number) => Point;
}

function axesFor(direction: DiagramDirection): Axes {
  return direction === "LR"
    ? { main: (p) => p.x, cross: (p) => p.y, point: (main, cross) => ({ x: main, y: cross }) }
    : { main: (p) => p.y, cross: (p) => p.x, point: (main, cross) => ({ x: cross, y: main }) };
}

const xy = (p: Point) => `${round(p.x)},${round(p.y)}`;

/** The node side edges leave from (`end` = far side along the flow) as [main, crossCenter, crossSize]. */
function side(node: LaidNode, axes: Axes, end: boolean): [number, number, number] {
  const lr = axes.main({ x: 1, y: 0 }) === 1;
  const mainStart = lr ? node.x : node.y;
  const mainSize = lr ? node.width : node.height;
  const crossSize = lr ? node.height : node.width;
  return [end ? mainStart + mainSize : mainStart, axes.cross(center(node)), crossSize];
}

/** Several edges on one side fan out along it, ordered to avoid crossings. */
function spread(index: number, count: number, crossSize: number): number {
  if (count <= 1) return 0;
  const spacing = Math.min(PORT_SPACING, (crossSize - 16) / (count - 1));
  return (index - (count - 1) / 2) * Math.max(spacing, 0);
}

function isForward(edge: LaidEdge, nodes: Map<string, LaidNode>, axes: Axes): boolean {
  const from = nodes.get(edge.edge.from);
  const to = nodes.get(edge.edge.to);
  if (!from || !to || from === to) return false;
  return side(to, axes, false)[0] > side(from, axes, true)[0] + 4;
}

function assignPorts(
  edges: LaidEdge[],
  nodes: Map<string, LaidNode>,
  axes: Axes,
): Map<string, { start: Point; end: Point }> {
  const outgoing = new Map<string, LaidEdge[]>();
  const incoming = new Map<string, LaidEdge[]>();
  for (const edge of edges) {
    outgoing.set(edge.edge.from, [...(outgoing.get(edge.edge.from) ?? []), edge]);
    incoming.set(edge.edge.to, [...(incoming.get(edge.edge.to) ?? []), edge]);
  }
  const toward = (edge: LaidEdge, id: string) => {
    if (edge.label) return axes.cross(center(edge.label));
    const other = nodes.get(id);
    return other ? axes.cross(center(other)) : 0;
  };
  const ports = new Map<string, { start: Point; end: Point }>();
  const place = (group: Map<string, LaidEdge[]>, outbound: boolean) => {
    for (const [id, list] of group) {
      const node = nodes.get(id);
      if (!node) continue;
      const sorted = [...list].sort(
        (a, b) =>
          toward(a, outbound ? a.edge.to : a.edge.from) -
          toward(b, outbound ? b.edge.to : b.edge.from),
      );
      const [main, cross, size] = side(node, axes, outbound);
      sorted.forEach((edge, index) => {
        const port = axes.point(main, cross + spread(index, sorted.length, size));
        const entry = ports.get(edge.edge.key) ?? { start: port, end: port };
        ports.set(edge.edge.key, outbound ? { ...entry, start: port } : { ...entry, end: port });
      });
    }
  };
  place(outgoing, true);
  place(incoming, false);
  return ports;
}

/** Cubic segments through `points`, each leaving and entering along the flow axis. */
function flowCurve(points: Point[], axes: Axes): { d: string; samples: Point[] } {
  const [first, ...rest] = points;
  if (!first) return { d: "", samples: [] };
  let d = `M${xy(first)}`;
  const samples: Point[] = [];
  let previous = first;
  for (const next of rest) {
    const half = (axes.main(next) - axes.main(previous)) / 2;
    const c1 = axes.point(axes.main(previous) + half, axes.cross(previous));
    const c2 = axes.point(axes.main(next) - half, axes.cross(next));
    d += ` C${xy(c1)} ${xy(c2)} ${xy(next)}`;
    for (let step = 1; step < 12; step += 1) {
      const t = step / 12;
      const u = 1 - t;
      const blend = (k: (p: Point) => number) =>
        u * u * u * k(previous) +
        3 * u * u * t * k(c1) +
        3 * u * t * t * k(c2) +
        t * t * t * k(next);
      samples.push({ x: blend((p) => p.x), y: blend((p) => p.y) });
    }
    previous = next;
  }
  return { d, samples };
}

/** A uniform B-spline through dagre's route (d3's `curveBasis`), for back edges and loops. */
function basisCurve(points: Point[]): string {
  const [first, second] = points;
  if (!first) return "";
  if (!second || points.length < 3) return `M${points.map(xy).join(" L")}`;
  let d = `M${xy(first)} L${xy({ x: (5 * first.x + second.x) / 6, y: (5 * first.y + second.y) / 6 })}`;
  const segment = (a: Point, b: Point, c: Point) => {
    const c1 = { x: (2 * a.x + b.x) / 3, y: (2 * a.y + b.y) / 3 };
    const c2 = { x: (a.x + 2 * b.x) / 3, y: (a.y + 2 * b.y) / 3 };
    const end = { x: (a.x + 4 * b.x + c.x) / 6, y: (a.y + 4 * b.y + c.y) / 6 };
    d += ` C${xy(c1)} ${xy(c2)} ${xy(end)}`;
  };
  for (let index = 2; index < points.length; index += 1) {
    segment(points[index - 2] as Point, points[index - 1] as Point, points[index] as Point);
  }
  const last = points[points.length - 1] as Point;
  segment(points[points.length - 2] as Point, last, last);
  return `${d} L${xy(last)}`;
}

/** The arrowhead whose tip is `tip`, pointing along the unit vector `(dx, dy)`. */
function arrowHead(tip: Point, dx: number, dy: number): string {
  const base = { x: tip.x - dx * ARROW_LENGTH, y: tip.y - dy * ARROW_LENGTH };
  const left = { x: base.x - dy * ARROW_HALF_WIDTH, y: base.y + dx * ARROW_HALF_WIDTH };
  const right = { x: base.x + dy * ARROW_HALF_WIDTH, y: base.y - dx * ARROW_HALF_WIDTH };
  return [tip, left, right].map(xy).join(" ");
}

function hitsOtherNode(samples: Point[], edge: LaidEdge, nodes: LaidNode[]): boolean {
  return nodes.some((node) => {
    if (node.node.id === edge.edge.from || node.node.id === edge.edge.to) return false;
    return samples.some(
      (p) =>
        p.x > node.x - CLEARANCE &&
        p.x < node.x + node.width + CLEARANCE &&
        p.y > node.y - CLEARANCE &&
        p.y < node.y + node.height + CLEARANCE,
    );
  });
}

/** Where the segment from `box`'s center toward `toward` leaves the box (dagre's `intersectRect`). */
function boundaryPoint(box: Box, toward: Point): Point {
  const { x, y } = center(box);
  const dx = toward.x - x;
  const dy = toward.y - y;
  let halfW = box.width / 2;
  let halfH = box.height / 2;
  if (dx === 0 && dy === 0) return { x, y: y + halfH };
  if (Math.abs(dy) * halfW > Math.abs(dx) * halfH) {
    if (dy < 0) halfH = -halfH;
    return { x: x + (halfH * dx) / dy, y: y + halfH };
  }
  if (dx < 0) halfW = -halfW;
  return { x: x + halfW, y: y + (halfW * dy) / dx };
}

function backEdge(edge: LaidEdge, nodes: Map<string, LaidNode>): EdgeGeometry {
  const points = [...edge.points];
  // Cards may have grown after layout (even ranks): end the route on their border.
  const from = nodes.get(edge.edge.from);
  const to = nodes.get(edge.edge.to);
  if (from && to && from !== to && points.length >= 2) {
    points[0] = boundaryPoint(from, points[1] as Point);
    points[points.length - 1] = boundaryPoint(to, points[points.length - 2] as Point);
  }
  const tip = points[points.length - 1];
  const before = points[points.length - 2];
  if (!tip || !before) return { d: "", arrow: "" };
  const length = Math.hypot(tip.x - before.x, tip.y - before.y) || 1;
  const dx = (tip.x - before.x) / length;
  const dy = (tip.y - before.y) / length;
  const end = { x: tip.x - dx * ARROW_LENGTH * 0.8, y: tip.y - dy * ARROW_LENGTH * 0.8 };
  return { d: basisCurve([...points.slice(0, -1), end]), arrow: arrowHead(tip, dx, dy) };
}

/**
 * Curves for every edge. Forward edges leave the source's far side and enter
 * the target's near side along the flow, spread when several share a side,
 * and take a single smooth S-curve (through their label) unless that would
 * cross another card, in which case they follow dagre's route around it.
 */
export function routeEdges(layout: DiagramLayout): Map<string, EdgeGeometry> {
  const axes = axesFor(layout.direction);
  const nodes = new Map(layout.nodes.map((node) => [node.node.id, node]));
  const forward = layout.edges.filter((edge) => isForward(edge, nodes, axes));
  const ports = assignPorts(forward, nodes, axes);
  const routes = new Map<string, EdgeGeometry>();
  for (const edge of layout.edges) {
    const port = ports.get(edge.edge.key);
    if (!port || !forward.includes(edge)) {
      routes.set(edge.edge.key, backEdge(edge, nodes));
      continue;
    }
    const end = axes.point(axes.main(port.end) - ARROW_LENGTH + 0.5, axes.cross(port.end));
    const label = edge.label ? [center(edge.label)] : [];
    let curve = flowCurve([port.start, ...label, end], axes);
    if (hitsOtherNode(curve.samples, edge, layout.nodes)) {
      curve = flowCurve([port.start, ...edge.points.slice(1, -1), end], axes);
    }
    const unit = axes.point(1, 0);
    routes.set(edge.edge.key, { d: curve.d, arrow: arrowHead(port.end, unit.x, unit.y) });
  }
  return routes;
}
