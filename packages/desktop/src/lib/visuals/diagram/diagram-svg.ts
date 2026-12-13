import type { EdgeGeometry } from "./diagram-edges";
import {
  NODE,
  type DiagramLayout,
  type LaidEdge,
  type LaidGroup,
  type LaidNode,
} from "./diagram-layout";
import { VISUAL_TONES } from "../visual-kit-tones";
import { round, SVG_NS } from "./diagram-shared";
import type { ToneRef } from "./diagram-spec";

export type IconFactory = (name: string) => SVGSVGElement | null;

interface DrawOptions {
  icon: IconFactory;
  /** Fade cards and edges in along the flow (first draw only). */
  entering: boolean;
}

function element<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

function toneStyle(tone: ToneRef | undefined): string | undefined {
  if (!tone) return undefined;
  // A kit tone paints with its theme token; a `--var` tone is used as is.
  return `--cd-tone: var(${tone.kind === "tone" ? VISUAL_TONES[tone.tone] : tone.name})`;
}

function classed(base: string, flags: Record<string, boolean>): string {
  return [
    base,
    ...Object.entries(flags)
      .filter(([, on]) => on)
      .map(([name]) => name),
  ].join(" ");
}

function textLines(
  doc: Document,
  lines: string[],
  x: number,
  top: number,
  lineHeight: number,
  className: string,
): SVGTextElement[] {
  return lines.map((line, index) => {
    const text = element(doc, "text", {
      class: className,
      x,
      y: top + index * lineHeight + lineHeight / 2,
      "dominant-baseline": "central",
    });
    text.textContent = line;
    return text;
  });
}

function drawGroup(doc: Document, laid: LaidGroup, delay: number): SVGGElement {
  const g = element(doc, "g", {
    class: classed("cd-group", { "has-tone": laid.group.tone !== undefined }),
    style: [toneStyle(laid.group.tone), `--cd-delay: ${delay}`].filter(Boolean).join("; "),
  });
  g.append(
    element(doc, "rect", {
      class: "cd-group-box",
      x: laid.x,
      y: laid.y,
      width: laid.width,
      height: laid.height,
      rx: 10,
    }),
  );
  const label = element(doc, "text", {
    class: "cd-group-label",
    x: laid.x + 12,
    y: laid.y + 16,
    "dominant-baseline": "central",
  });
  label.textContent = laid.label.toUpperCase();
  g.append(label);
  return g;
}

function edgeGroup(doc: Document, laid: LaidEdge, delay: number): SVGGElement {
  const { edge } = laid;
  return element(doc, "g", {
    class: classed("cd-edge", { "has-tone": edge.tone !== undefined, "is-dashed": edge.dashed }),
    style: [toneStyle(edge.tone), `--cd-delay: ${delay}`].filter(Boolean).join("; "),
    "data-from": edge.from,
    "data-to": edge.to,
  });
}

/** The edge's curve and arrowhead, and its label chip as a separate layer item. */
function drawEdge(
  doc: Document,
  laid: LaidEdge,
  route: EdgeGeometry | undefined,
  delay: number,
): { line: SVGGElement; label?: SVGGElement } {
  const line = edgeGroup(doc, laid, delay);
  if (route) {
    line.append(element(doc, "path", { class: "cd-edge-path", d: route.d }));
    line.append(element(doc, "polygon", { class: "cd-edge-arrow", points: route.arrow }));
  }
  const chip = laid.label;
  if (!chip) return { line };
  const label = edgeGroup(doc, laid, delay);
  label.append(
    element(doc, "rect", {
      class: "cd-edge-chip",
      x: chip.x,
      y: chip.y,
      width: chip.width,
      height: chip.height,
      rx: 5,
    }),
    ...textLines(doc, chip.lines, chip.x + chip.width / 2, chip.y + 3, 14, "cd-edge-text"),
  );
  for (const text of label.querySelectorAll("text")) text.setAttribute("text-anchor", "middle");
  return { line, label };
}

function nodeIcon(doc: Document, laid: LaidNode, icon: IconFactory): SVGElement[] {
  const name = laid.node.icon;
  const glyph = laid.icon && name !== undefined ? icon(name) : null;
  if (!glyph) return [];
  const top = (laid.height - NODE.icon) / 2;
  const chip = element(doc, "rect", {
    class: "cd-icon-chip",
    x: NODE.padX,
    y: top,
    width: NODE.icon,
    height: NODE.icon,
    rx: 7,
  });
  const size = 16;
  for (const [attribute, value] of Object.entries({
    x: NODE.padX + (NODE.icon - size) / 2,
    y: top + (NODE.icon - size) / 2,
    width: size,
    height: size,
  })) {
    glyph.setAttribute(attribute, String(value));
  }
  glyph.classList.add("cd-icon");
  glyph.setAttribute("aria-hidden", "true");
  return [chip, glyph];
}

function drawNode(doc: Document, laid: LaidNode, icon: IconFactory, delay: number): SVGGElement {
  const { node, width, height } = laid;
  const g = element(doc, "g", {
    class: classed("cd-node", {
      "has-tone": node.tone !== undefined,
      "is-highlight": node.highlight,
      "is-file": node.file !== undefined,
    }),
    transform: `translate(${round(laid.x)} ${round(laid.y)})`,
    style: [toneStyle(node.tone), `--cd-delay: ${delay}`].filter(Boolean).join("; "),
    "data-id": node.id,
  });
  if (node.file !== undefined) {
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "link");
    g.setAttribute(
      "aria-label",
      `${node.label}: open ${node.file}${node.line ? `:${node.line}` : ""}`,
    );
  }
  if (node.highlight) {
    g.append(
      element(doc, "rect", {
        class: "cd-ring",
        x: -4,
        y: -4,
        width: width + 8,
        height: height + 8,
        rx: 11,
      }),
    );
  }
  g.append(element(doc, "rect", { class: "cd-card", x: 0, y: 0, width, height, rx: 8 }));
  const icons = nodeIcon(doc, laid, icon);
  g.append(...icons);
  const textX = NODE.padX + (icons.length > 0 ? NODE.icon + NODE.iconGap : 0);
  const top = (height - laid.textHeight) / 2;
  g.append(...textLines(doc, laid.labelLines, textX, top, NODE.labelLine, "cd-label"));
  const detailTop = top + laid.labelLines.length * NODE.labelLine + NODE.detailGap;
  const detailClass = laid.fileDetail ? "cd-detail is-file" : "cd-detail";
  g.append(...textLines(doc, laid.detailLines, textX, detailTop, NODE.detailLine, detailClass));
  if (node.file !== undefined) {
    const x = width - 15;
    const y = 9;
    g.append(
      element(doc, "path", {
        class: "cd-file-mark",
        d: `M${x} ${y + 6} L${x + 6} ${y} M${x + 1.5} ${y} H${x + 6} V${y + 4.5}`,
      }),
    );
  }
  return g;
}

/** Entrance delay (ms) of something at `position` along the flow. */
function delayAt(layout: DiagramLayout, x: number, y: number): number {
  const along =
    layout.direction === "LR" ? x / Math.max(layout.width, 1) : y / Math.max(layout.height, 1);
  return Math.round(Math.min(Math.max(along, 0), 1) * 240);
}

/** Sets `svg`'s drawn size: `layout` at `scale`. */
export function sizeDiagram(svg: SVGSVGElement, layout: DiagramLayout, scale: number): void {
  svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
  svg.setAttribute("width", String(Math.round(layout.width * scale)));
  svg.setAttribute("height", String(Math.round(layout.height * scale)));
}

/** Replaces `svg`'s content with `layout`, drawn at `scale`. */
export function drawDiagram(
  svg: SVGSVGElement,
  layout: DiagramLayout,
  routes: Map<string, EdgeGeometry>,
  scale: number,
  options: DrawOptions,
): void {
  const doc = svg.ownerDocument;
  sizeDiagram(svg, layout, scale);
  svg.classList.toggle("is-entering", options.entering);
  const groups = layout.groups.map((group) =>
    drawGroup(doc, group, delayAt(layout, group.x, group.y)),
  );
  const edges = layout.edges.map((edge) => {
    const first = edge.points[0] ?? { x: 0, y: 0 };
    return drawEdge(doc, edge, routes.get(edge.edge.key), delayAt(layout, first.x, first.y) + 120);
  });
  const nodes = layout.nodes.map((node) =>
    drawNode(doc, node, options.icon, delayAt(layout, node.x, node.y)),
  );
  // Labels sit above every curve, so no other edge crosses a chip.
  const labels = edges.flatMap((edge) => (edge.label ? [edge.label] : []));
  svg.replaceChildren(...groups, ...edges.map((edge) => edge.line), ...labels, ...nodes);
}
