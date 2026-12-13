import { graphlib, layout as dagreLayout } from "@dagrejs/dagre";
import type { EdgeLabel, GraphLabel, NodeLabel, Point } from "@dagrejs/dagre";

import type {
  DiagramDirection,
  DiagramEdge,
  DiagramGroup,
  DiagramNode,
  DiagramSpec,
} from "./diagram-spec";
import type { Box } from "./diagram-shared";
import { clampText, widest, wrapText, type MeasureText, type TextStyle } from "./diagram-text";

/** Card metrics, on DESIGN.md's type scale: 13px titles, 11px details. */
export const NODE = {
  padX: 12,
  padY: 10,
  icon: 28,
  iconGap: 10,
  labelLine: 17,
  detailLine: 15,
  detailGap: 2,
  fileCorner: 14,
  minWidth: 96,
};
/** The widest a card grows; narrower attempts wrap more. */
const MAX_CARD_WIDTH = 220;
const EDGE_LABEL = { padX: 6, padY: 3, line: 14, maxWidth: 140 };
const GROUP_LABEL = { size: 11, inset: 12 };

export interface LaidNode extends Box {
  node: DiagramNode;
  labelLines: string[];
  detailLines: string[];
  /** The label and detail lines' height, centred in the card. */
  textHeight: number;
  /** The detail line is the file reference (mono) because the node has no detail. */
  fileDetail: boolean;
  icon: boolean;
}

export interface LaidEdge {
  edge: DiagramEdge;
  points: Point[];
  label?: Box & { lines: string[] };
}

export interface LaidGroup extends Box {
  group: DiagramGroup;
  label: string;
}

export interface DiagramLayout {
  direction: DiagramDirection;
  width: number;
  height: number;
  nodes: LaidNode[];
  edges: LaidEdge[];
  groups: LaidGroup[];
}

export interface LayoutOptions {
  measure: MeasureText;
  fontFamily: string;
  monoFamily: string;
  hasIcon: (name: string) => boolean;
}

/** How large a card may grow, and whether it shows its icon. */
interface CardSize {
  maxWidth: number;
  icons: boolean;
}

const LABEL_STYLE = (family: string): TextStyle => ({ size: 13, weight: 600, family });
const DETAIL_STYLE = (family: string): TextStyle => ({ size: 11, weight: 400, family });
const EDGE_STYLE = (family: string): TextStyle => ({ size: 11, weight: 500, family });

/** The file's base name (and line), shown as the detail of a file node without one. */
function fileReference(node: DiagramNode): string | undefined {
  if (node.file === undefined) return undefined;
  const name = node.file.split(/[\\/]/).pop() || node.file;
  return clampText(node.line === undefined ? name : `${name}:${node.line}`);
}

function sizeNode(node: DiagramNode, card: CardSize, options: LayoutOptions): LaidNode {
  const icon = card.icons && node.icon !== undefined && options.hasIcon(node.icon);
  const reserved =
    NODE.padX * 2 + (icon ? NODE.icon + NODE.iconGap : 0) + (node.file ? NODE.fileCorner : 0);
  const labelStyle = LABEL_STYLE(options.fontFamily);
  // A narrower card never cuts its title's longest word (an identifier such
  // as `restart_continuations`), up to the widest card.
  const longestWord = widest(node.label.split(/\s+/), (word) => options.measure(word, labelStyle));
  const maxWidth = Math.max(
    card.maxWidth,
    Math.min(MAX_CARD_WIDTH, Math.ceil(longestWord + reserved)),
  );
  const textWidth = Math.max(maxWidth - reserved, 48);
  const fileText = node.detail === undefined ? fileReference(node) : undefined;
  const detailStyle = DETAIL_STYLE(
    fileText === undefined ? options.fontFamily : options.monoFamily,
  );
  const measureLabel = (text: string) => options.measure(text, labelStyle);
  const measureDetail = (text: string) => options.measure(text, detailStyle);
  const labelLines = wrapText(node.label, textWidth, 2, measureLabel);
  const detail = node.detail ?? fileText;
  const detailLines = detail === undefined ? [] : wrapText(detail, textWidth, 3, measureDetail);
  const contentWidth = Math.max(
    widest(labelLines, measureLabel),
    widest(detailLines, measureDetail),
  );
  const textHeight =
    labelLines.length * NODE.labelLine +
    (detailLines.length > 0 ? NODE.detailGap + detailLines.length * NODE.detailLine : 0);
  return {
    node,
    x: 0,
    y: 0,
    width: Math.max(NODE.minWidth, Math.ceil(contentWidth + reserved)),
    height: Math.ceil(Math.max(textHeight, icon ? NODE.icon : 0) + NODE.padY * 2),
    labelLines,
    detailLines,
    textHeight,
    fileDetail: fileText !== undefined,
    icon,
  };
}

function sizeEdgeLabel(edge: DiagramEdge, options: LayoutOptions): LaidEdge["label"] {
  if (edge.label === undefined) return undefined;
  const style = EDGE_STYLE(options.fontFamily);
  const measure = (text: string) => options.measure(text, style);
  const lines = wrapText(edge.label, EDGE_LABEL.maxWidth, 2, measure);
  return {
    x: 0,
    y: 0,
    width: Math.ceil(widest(lines, measure) + EDGE_LABEL.padX * 2),
    height: lines.length * EDGE_LABEL.line + EDGE_LABEL.padY * 2,
    lines,
  };
}

const nodeKey = (id: string) => `n:${id}`;
const groupKey = (id: string) => `g:${id}`;

type Ranker = "network-simplex" | "longest-path";
const RANKERS: readonly Ranker[] = ["network-simplex", "longest-path"];

/** Spacing: groups need room for their label inside their padding. */
function graphLabel(direction: DiagramDirection, grouped: boolean, ranker: Ranker): GraphLabel {
  return direction === "LR"
    ? {
        ranker,
        rankdir: "LR",
        nodesep: grouped ? 40 : 22,
        ranksep: 64,
        edgesep: 14,
        marginx: 8,
        marginy: 8,
      }
    : {
        ranker,
        rankdir: "TB",
        nodesep: grouped ? 36 : 28,
        ranksep: grouped ? 60 : 48,
        edgesep: 14,
        marginx: 8,
        marginy: 8,
      };
}

/**
 * Cards of one rank share their extent along the flow (a column's width in
 * LR, a row's height in TB), so ranks read as tidy columns or rows. Safe
 * after layout: dagre already spaced each rank by its largest card.
 */
function evenRanks(
  nodes: LaidNode[],
  rankOf: (node: LaidNode) => number | undefined,
  direction: DiagramDirection,
): LaidNode[] {
  const lr = direction === "LR";
  const extent = new Map<number, number>();
  for (const node of nodes) {
    const rank = rankOf(node);
    if (rank === undefined) continue;
    extent.set(rank, Math.max(extent.get(rank) ?? 0, lr ? node.width : node.height));
  }
  return nodes.map((node) => {
    const rank = rankOf(node);
    const size = rank === undefined ? undefined : extent.get(rank);
    if (size === undefined) return node;
    return lr
      ? { ...node, x: node.x - (size - node.width) / 2, width: size }
      : { ...node, y: node.y - (size - node.height) / 2, height: size };
  });
}

function runDagre(
  spec: DiagramSpec,
  direction: DiagramDirection,
  ranker: Ranker,
  nodes: LaidNode[],
  labels: Map<string, LaidEdge["label"]>,
): DiagramLayout {
  const graph = new graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>({
    compound: true,
    multigraph: true,
  });
  graph.setGraph(graphLabel(direction, spec.groups.length > 0, ranker));
  for (const group of spec.groups) graph.setNode(groupKey(group.id), { width: 0, height: 0 });
  for (const laid of nodes) {
    graph.setNode(nodeKey(laid.node.id), { width: laid.width, height: laid.height });
    if (laid.node.group !== undefined) {
      graph.setParent(nodeKey(laid.node.id), groupKey(laid.node.group));
    }
  }
  for (const edge of spec.edges) {
    const label = labels.get(edge.key);
    const config: EdgeLabel = label
      ? { width: label.width, height: label.height, labelpos: "c" }
      : {};
    graph.setEdge(nodeKey(edge.from), nodeKey(edge.to), config, edge.key);
  }
  dagreLayout(graph);
  const box = (key: string): Box => {
    const value = graph.node(key);
    return {
      x: (value.x ?? 0) - value.width / 2,
      y: (value.y ?? 0) - value.height / 2,
      width: value.width,
      height: value.height,
    };
  };
  const placed = evenRanks(
    nodes.map((laid) => ({ ...laid, ...box(nodeKey(laid.node.id)) })),
    (laid) => graph.node(nodeKey(laid.node.id)).rank,
    direction,
  );
  const edges = spec.edges.map((edge): LaidEdge => {
    const value = graph.edge(nodeKey(edge.from), nodeKey(edge.to), edge.key);
    const size = labels.get(edge.key);
    const label =
      size && value.x !== undefined && value.y !== undefined
        ? { ...size, x: value.x - size.width / 2, y: value.y - size.height / 2 }
        : undefined;
    return { edge, points: value.points ?? [], label };
  });
  const groups = spec.groups.map((group) => ({
    group,
    label: group.label,
    ...box(groupKey(group.id)),
  }));
  const size = graph.graph();
  return {
    direction,
    width: Math.ceil(size.width ?? 0),
    height: Math.ceil(size.height ?? 0),
    nodes: placed,
    edges,
    groups,
  };
}

function fitGroupLabels(layout: DiagramLayout, options: LayoutOptions): DiagramLayout {
  const style: TextStyle = { size: GROUP_LABEL.size, weight: 600, family: options.fontFamily };
  // Uppercase with letter spacing: measure the drawn form, with margin for the tracking.
  const measure = (text: string) => options.measure(text.toUpperCase(), style) + text.length * 0.6;
  for (const group of layout.groups) {
    const room = group.width - GROUP_LABEL.inset * 2;
    group.label = wrapText(group.group.label, room, 1, measure)[0] ?? "";
  }
  return layout;
}

/** Above this many nodes only one ranker runs: the layouts get costly. */
const SINGLE_RANKER_NODES = 30;

/** Every ranker's layout with `card`-sized cards: what one attempt can choose from. */
function layoutsFor(
  spec: DiagramSpec,
  direction: DiagramDirection,
  card: CardSize,
  options: LayoutOptions,
): DiagramLayout[] {
  const nodes = spec.nodes.map((node) => sizeNode(node, card, options));
  const labels = new Map(spec.edges.map((edge) => [edge.key, sizeEdgeLabel(edge, options)]));
  // Network simplex usually reads best; longest path packs some graphs (hubs
  // with many groups) noticeably smaller.
  const rankers = spec.nodes.length > SINGLE_RANKER_NODES ? RANKERS.slice(0, 1) : RANKERS;
  return rankers.map((ranker) =>
    fitGroupLabels(runDagre(spec, direction, ranker, nodes, labels), options),
  );
}

/** One that fits the container wins; between equals, a clearly smaller one. */
function pick(layouts: DiagramLayout[], available: number): DiagramLayout {
  const area = (layout: DiagramLayout) => layout.width * layout.height;
  const fits = (layout: DiagramLayout) => layout.width <= available;
  const better = (a: DiagramLayout, b: DiagramLayout) =>
    fits(a) !== fits(b) ? (fits(b) ? b : a) : area(b) < area(a) * 0.9 ? b : a;
  const [first, ...others] = layouts;
  if (!first) throw new Error("cadencr.diagram: no layout was attempted");
  return others.reduce(better, first);
}

/**
 * Widest card first; narrower cards wrap more, and the narrowest give their
 * icon's room back to the text. Left to right stops before those: past that,
 * top to bottom reads better than cramped columns.
 */
const ATTEMPTS: Record<DiagramDirection, readonly CardSize[]> = {
  LR: [
    { maxWidth: MAX_CARD_WIDTH, icons: true },
    { maxWidth: 184, icons: true },
    { maxWidth: 152, icons: true },
  ],
  TB: [
    { maxWidth: MAX_CARD_WIDTH, icons: true },
    { maxWidth: 184, icons: true },
    { maxWidth: 152, icons: true },
    { maxWidth: 152, icons: false },
    { maxWidth: 128, icons: false },
  ],
};

/** Lays out a diagram at a given container width. */
export type DiagramLayouter = (available: number) => DiagramLayout;

/**
 * Positions for every node, edge and group, at the first of these that fits
 * the container: the requested direction with narrower and narrower cards,
 * then (for a left-to-right diagram) top to bottom. When nothing fits, the
 * narrowest result is returned and the caller scales it down as a last resort.
 * The layouts don't depend on the width, only the choice does: each one is
 * computed once, so a resize only chooses again.
 */
export function createLayouter(spec: DiagramSpec, options: LayoutOptions): DiagramLayouter {
  const directions: DiagramDirection[] = spec.direction === "LR" ? ["LR", "TB"] : ["TB"];
  const memo = new Map<string, DiagramLayout[]>();
  const layoutsAt = (direction: DiagramDirection, card: CardSize) => {
    const key = `${direction}:${card.maxWidth}:${card.icons}`;
    let layouts = memo.get(key);
    if (!layouts) {
      layouts = layoutsFor(spec, direction, card, options);
      memo.set(key, layouts);
    }
    return layouts;
  };
  return (available) => {
    let best: DiagramLayout | undefined;
    for (const direction of directions) {
      for (const card of ATTEMPTS[direction]) {
        const layout = pick(layoutsAt(direction, card), available);
        if (layout.width <= available) return layout;
        if (!best || layout.width < best.width) best = layout;
      }
    }
    if (!best) throw new Error("cadencr.diagram: no layout was attempted");
    return best;
  };
}
