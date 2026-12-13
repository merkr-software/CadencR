import dagre from "@dagrejs/dagre";

import { routeEdges } from "./diagram-edges";
import { createLayouter, type DiagramLayout, type DiagramLayouter } from "./diagram-layout";
import { SVG_NS } from "./diagram-shared";
import { parseDiagramSpec, type DiagramSpec } from "./diagram-spec";
import { DIAGRAM_CSS, DIAGRAM_STYLE_ID } from "./diagram-style";
import { drawDiagram, sizeDiagram, type IconFactory } from "./diagram-svg";
import { createTextMeasure } from "./diagram-text";

/**
 * `cadencr:diagram` — what `<script src="cadencr:diagram">` runs inside an
 * HTML visual: dagre (as `window.dagre`) plus `cadencr.diagram(container,
 * spec)`, which lays out a node/edge graph and draws it as a themed SVG. This
 * module is bundled on its own into a classic script (electron.vite.config.ts)
 * and never runs in the app itself.
 */

/** The part of the visual bridge's `window.cadencr` the diagram uses. */
interface CadencrBridge {
  icon?: (name: string) => SVGSVGElement | null;
  openFile?: (path: string, line?: number) => void;
  diagram?: (container: unknown, spec: unknown) => SVGSVGElement;
}

type DiagramWindow = Window & typeof globalThis & { cadencr?: CadencrBridge; dagre?: unknown };

const FALLBACK_WIDTH = 640;
/** Scaled below this, 13px titles drop under 11px: the diagram scrolls sideways instead. */
const MIN_SCALE = 0.85;
/** How long the entrance plays before the diagram settles. */
const ENTRANCE_MS = 900;

function resolveContainer(win: DiagramWindow, container: unknown): HTMLElement {
  const target = typeof container === "string" ? win.document.querySelector(container) : container;
  if (target instanceof win.HTMLElement) return target;
  throw new Error(
    "cadencr.diagram: the first argument must be an element or a CSS selector that matches one",
  );
}

function ensureStyle(doc: Document): void {
  if (doc.getElementById(DIAGRAM_STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = DIAGRAM_STYLE_ID;
  style.textContent = DIAGRAM_CSS;
  doc.head.append(style);
}

/** Each node with itself and the nodes one edge away. */
function neighbourhoods(spec: DiagramSpec): Map<string, Set<string>> {
  const neighbours = new Map<string, Set<string>>();
  for (const node of spec.nodes) neighbours.set(node.id, new Set([node.id]));
  for (const edge of spec.edges) {
    neighbours.get(edge.from)?.add(edge.to);
    neighbours.get(edge.to)?.add(edge.from);
  }
  return neighbours;
}

/**
 * Hovering (or focusing) a card brings out its edges and neighbours. The
 * pointer can leave the frame in one jump without crossing the diagram's
 * edge, so leaving the document or the window ends the hover too; a card
 * with keyboard focus keeps its emphasis when the pointer goes. Returns what
 * puts the current emphasis back on freshly drawn cards.
 */
function wireInteractions(
  win: DiagramWindow,
  svg: SVGSVGElement,
  spec: DiagramSpec,
  signal: AbortSignal,
): () => void {
  const neighbours = neighbourhoods(spec);
  const files = new Map(spec.nodes.map((node) => [node.id, node]));
  const nodeOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<SVGGElement>(".cd-node") : null;
  const idOf = (target: EventTarget | null) => nodeOf(target)?.dataset.id ?? null;
  let current: string | null = null;
  const apply = () => {
    const id = current;
    const near = id === null ? undefined : neighbours.get(id);
    svg.classList.toggle("is-focused", near !== undefined);
    for (const node of svg.querySelectorAll<SVGGElement>(".cd-node")) {
      node.classList.toggle("is-near", near?.has(node.dataset.id ?? "") ?? false);
    }
    for (const edge of svg.querySelectorAll<SVGGElement>(".cd-edge")) {
      const touches = id !== null && (edge.dataset.from === id || edge.dataset.to === id);
      edge.classList.toggle("is-near", touches);
    }
  };
  // `pointerover` fires on every child element the pointer crosses.
  const emphasize = (id: string | null) => {
    if (id === current) return;
    current = id;
    apply();
  };
  const focused = () => {
    const active = win.document.activeElement;
    return active && svg.contains(active) ? idOf(active) : null;
  };
  const endHover = () => emphasize(focused());
  const open = (target: EventTarget | null) => {
    const node = files.get(idOf(target) ?? "");
    if (node?.file !== undefined) win.cadencr?.openFile?.(node.file, node.line);
  };
  const options = { signal };
  svg.addEventListener(
    "pointerover",
    (event) => emphasize(idOf(event.target) ?? focused()),
    options,
  );
  svg.addEventListener("pointerleave", endHover, options);
  win.document.documentElement.addEventListener("mouseleave", endHover, options);
  win.addEventListener("blur", () => emphasize(null), options);
  svg.addEventListener("focusin", (event) => emphasize(idOf(event.target)), options);
  svg.addEventListener("focusout", () => emphasize(null), options);
  svg.addEventListener("click", (event) => open(event.target), options);
  svg.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(event.target);
    },
    options,
  );
  return apply;
}

/**
 * Whether the diagram plays its entrance: not under reduced motion, nor when
 * the frame says animations are off (the app's setting, or a visual that
 * already painted once).
 */
function animates(win: DiagramWindow): boolean {
  if (win.document.documentElement.getAttribute("data-animations") === "off") return false;
  return (
    typeof win.matchMedia !== "function" ||
    !win.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * The draw: lays out at the container's width and draws. Layouts are kept
 * for the renderer's life (a width change only chooses again, and only
 * resizes when the choice is the same); a forced draw measures afresh, since
 * widths measured before the web font loaded are stale after.
 */
function createRenderer(
  win: DiagramWindow,
  container: HTMLElement,
  spec: DiagramSpec,
  svg: SVGSVGElement,
  signal: AbortSignal,
) {
  const bridge = win.cadencr ?? {};
  const icon: IconFactory = (name) =>
    typeof bridge.icon === "function" ? bridge.icon(name) : null;
  let layouter: DiagramLayouter | undefined;
  let drawn: DiagramLayout | undefined;
  let drawnWidth = -1;
  let settle = 0;
  let entering = animates(win);
  signal.addEventListener("abort", () => win.clearTimeout(settle));
  const measured = (): DiagramLayouter => {
    const computed = win.getComputedStyle(svg);
    return createLayouter(spec, {
      measure: createTextMeasure(win.document),
      fontFamily: computed.fontFamily || "sans-serif",
      monoFamily: computed.getPropertyValue("--font-mono").trim() || "monospace",
      hasIcon: (name) => icon(name) !== null,
    });
  };
  /** Returns whether the cards were drawn anew. */
  return (force: boolean): boolean => {
    const available = Math.floor(container.clientWidth) || FALLBACK_WIDTH;
    if (!force && available === drawnWidth) return false;
    drawnWidth = available;
    if (force || !layouter) layouter = measured();
    const layout = layouter(available);
    // Scaling down is the last resort, after narrower cards and the top-to-bottom fallback.
    const scale = Math.max(MIN_SCALE, Math.min(1, available / Math.max(layout.width, 1)));
    if (layout === drawn) {
      sizeDiagram(svg, layout, scale);
      return false;
    }
    drawn = layout;
    drawDiagram(svg, layout, routeEdges(layout), scale, { icon, entering });
    if (entering && settle === 0) {
      // Redraws while the entrance plays (the web font arriving) replay it.
      settle = win.setTimeout(() => {
        entering = false;
        svg.classList.remove("is-entering");
      }, ENTRANCE_MS);
    }
    return true;
  };
}

/**
 * While the diagram is wider than its scroller, a fade on each edge that
 * still hides cards says there is more, and the scroller becomes a focusable
 * region (arrow keys scroll it; trackpads and shift-wheel scroll it natively).
 * Layout is read once per scroll frame and after each draw or resize, never
 * continuously. Returns the update, for the draw and resize paths to call.
 */
function trackOverflow(win: DiagramWindow, scroller: HTMLElement, signal: AbortSignal): () => void {
  let frame = 0;
  const update = () => {
    frame = 0;
    const hidden = scroller.scrollWidth - scroller.clientWidth;
    const overflowing = hidden > 1;
    scroller.classList.toggle("fade-left", overflowing && scroller.scrollLeft > 1);
    scroller.classList.toggle("fade-right", overflowing && scroller.scrollLeft < hidden - 1);
    if (overflowing) {
      scroller.tabIndex = 0;
      scroller.setAttribute("role", "region");
      if (!scroller.hasAttribute("aria-label")) {
        scroller.setAttribute("aria-label", "Diagram, scrolls sideways");
      }
    } else {
      scroller.removeAttribute("tabindex");
      scroller.removeAttribute("role");
    }
  };
  scroller.addEventListener(
    "scroll",
    () => {
      if (frame === 0) frame = win.requestAnimationFrame(update);
    },
    { passive: true, signal },
  );
  signal.addEventListener("abort", () => win.cancelAnimationFrame(frame));
  return update;
}

/** Keeps the diagram at the container's width, and redraws once the web font is in. */
function keepLaidOut(
  win: DiagramWindow,
  container: HTMLElement,
  svg: SVGSVGElement,
  render: (force: boolean) => void,
  signal: AbortSignal,
): void {
  let frame = 0;
  const observer = new win.ResizeObserver(() => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => render(false));
  });
  observer.observe(container);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    win.cancelAnimationFrame(frame);
  });
  // Text was measured in whatever font was ready; measure again in the real one.
  // A font that fails to load leaves the fallback measurements, which are right.
  const doc = win.document;
  const family = win.getComputedStyle(svg).fontFamily;
  const fonts = [`600 13px ${family}`, `400 11px ${family}`, `500 11px ${family}`];
  if (doc.fonts && !fonts.every((font) => doc.fonts.check(font))) {
    const redraw = () => {
      if (!signal.aborted) render(true);
    };
    void Promise.all(fonts.map((font) => doc.fonts.load(font))).then(redraw, redraw);
  }
}

/**
 * Draws `rawSpec` into `rawContainer` and keeps it laid out at the container's
 * width. A diagram drawn before in the same container (an explainer redrawing
 * on a toggle) is disposed first: its observer, listeners and pending redraws.
 */
function diagram(
  win: DiagramWindow,
  disposers: WeakMap<HTMLElement, () => void>,
  rawContainer: unknown,
  rawSpec: unknown,
): SVGSVGElement {
  const doc = win.document;
  const container = resolveContainer(win, rawContainer);
  const spec = parseDiagramSpec(rawSpec);
  disposers.get(container)?.();
  const controller = new AbortController();
  const { signal } = controller;
  disposers.set(container, () => controller.abort());
  ensureStyle(doc);
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "cd-diagram");
  svg.setAttribute("role", "group");
  svg.setAttribute("aria-label", `Diagram: ${spec.nodes.map((node) => node.label).join(", ")}`);
  // Scrolls sideways only when even the smallest legible scale is too wide.
  const scroller = doc.createElement("div");
  scroller.className = "cd-scroll";
  scroller.append(svg);
  container.replaceChildren(scroller);
  const restoreEmphasis = wireInteractions(win, svg, spec, signal);
  const draw = createRenderer(win, container, spec, svg, signal);
  const overflow = trackOverflow(win, scroller, signal);
  const render = (force: boolean) => {
    if (draw(force)) restoreEmphasis();
    overflow();
  };
  render(true);
  keepLaidOut(win, container, svg, render, signal);
  return svg;
}

/** Publishes dagre and `cadencr.diagram` on the visual's window. */
export function installDiagram(win: DiagramWindow): void {
  const disposers = new WeakMap<HTMLElement, () => void>();
  win.dagre = dagre;
  win.cadencr ??= {};
  win.cadencr.diagram = (container, spec) => diagram(win, disposers, container, spec);
}
