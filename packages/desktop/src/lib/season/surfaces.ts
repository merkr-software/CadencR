import type { SeasonSurfaceRect } from "./snow-types";

/**
 * Elements carrying this attribute are snow landing surfaces. Only mark boxes
 * that read as boxes on their own (a border or a fill): sidebar rows, message
 * bubbles, error cards, the tab strip, prompt chips, the prompt box and the
 * sidebar preview the display options render. Bare text rows, dividers and
 * invisible layout wrappers must stay unmarked, or the snow lands on thin air.
 *
 * The attribute value names the surface. Inside a message block it is
 * prefixed with the block id, so drifts survive DOM recycling and rescans;
 * empty values fall back to a per-element id from a WeakMap.
 *
 * Only what the user is focused on holds snow: a surface that also carries
 * `data-season-inert` (an inactive conversation row, an unfocused pane) lets
 * flakes pass through and sheds the snow it had.
 */
export const SEASON_SURFACE_ATTR = "data-season-surface";
const SEASON_INERT_ATTR = "data-season-inert";

/**
 * Scrollers that hide whatever part of a box lies outside their viewport.
 * `data-season-clip` marks a plain `overflow-y-auto` box that clips surfaces
 * the way the virtualized lists do.
 */
const CLIP_SELECTOR = [
  "[data-virtuoso-scroller]",
  "[data-transcript-scroller]",
  "[data-radix-scroll-area-viewport]",
  "[data-season-clip]",
].join(", ");
const MIN_WIDTH = 8;
const MIN_HEIGHT = 4;
/** Upper bound on how far a rounded corner insets the snow-bearing span (px). */
const MAX_CORNER_INSET = 12;

const elementIds = new WeakMap<Element, number>();
let nextElementId = 0;

type SnowSpan = Omit<SeasonSurfaceRect, "id" | "inert">;

/** A surface's rect and the element it came from. */
export interface SeasonSurfaceEntry {
  rect: SeasonSurfaceRect;
  element: HTMLElement;
}

/**
 * Collect every visible season surface with the element behind it, so a
 * scroller can re-measure its own boxes later without touching the document.
 * Layout reads (`getBoundingClientRect`) happen only when the caller decides to
 * scan: the snow overlay gates this behind a dirty flag and a throttle, never
 * per render.
 */
export function scanSeasonSurfaces(): SeasonSurfaceEntry[] {
  const elements = [...document.querySelectorAll(`[${SEASON_SURFACE_ATTR}]`)].filter(
    (el): el is HTMLElement => el instanceof HTMLElement,
  );
  // The first element in document order owns the bare name, so the one already
  // on screen keeps its id, and its drift, when a hidden workspace or a split
  // pane mounts a second element under the same name. Latecomers are suffixed
  // by element rather than by scan position, which keeps them steady when the
  // owner scrolls out of view. A name is freed when its owner leaves the page:
  // that is the DOM recycling name-based ids exist to survive.
  const owner = new Map<string, Element>();
  const baseById = new Map<Element, string>();
  for (const el of elements) {
    const base = surfaceId(el);
    baseById.set(el, base);
    if (!owner.has(base)) owner.set(base, el);
  }
  const clipRects = new Map<Element, DOMRect>();
  const entries: SeasonSurfaceEntry[] = [];
  for (const el of elements) {
    const span = snowSpan(el, clipRects);
    if (span == null) continue;
    const base = baseById.get(el) ?? surfaceId(el);
    const inert = el.hasAttribute(SEASON_INERT_ATTR) ? { inert: true } : {};
    const id = owner.get(base) === el ? base : `${base}#${elementId(el)}`;
    entries.push({ rect: { id, ...span, ...inert }, element: el });
  }
  return entries;
}

/** The rects alone, for callers that never scope a re-measure. */
export function collectSeasonSurfaces(): SeasonSurfaceRect[] {
  return scanSeasonSurfaces().map((entry) => entry.rect);
}

/**
 * Re-measure the surfaces a scan already found, and nothing else: this is what
 * a scroller does to its own boxes while it moves. The ids stay the ones the
 * scan gave them, so a repeated measurement can never rename a surface and lose
 * the snow it holds; elements that left the page are dropped.
 */
export function measureSurfaces(entries: readonly SeasonSurfaceEntry[]): SeasonSurfaceRect[] {
  const clipRects = new Map<Element, DOMRect>();
  const rects: SeasonSurfaceRect[] = [];
  for (const { rect, element } of entries) {
    if (!element.isConnected) continue;
    const span = snowSpan(element, clipRects);
    if (span == null) continue;
    const inert = element.hasAttribute(SEASON_INERT_ATTR) ? { inert: true } : {};
    rects.push({ id: rect.id, ...span, ...inert });
  }
  return rects;
}

/**
 * The part of a box's top edge snow can actually rest on: visible (inside the
 * viewport and any scroller around it) and inset from rounded corners.
 */
function snowSpan(el: HTMLElement, clipRects: Map<Element, DOMRect>): SnowSpan | null {
  const box = el.getBoundingClientRect();
  if (box.width < MIN_WIDTH || box.height < MIN_HEIGHT) return null;
  if (box.top < 0 || box.top > window.innerHeight) return null;
  let left = box.left;
  let right = box.right;
  let group: string | undefined;
  // Every clipping ancestor hides what lies outside it, sticky headers included:
  // a row the outer scroller moved behind its own header must not hold snow. The
  // innermost one still names the group, since that is what scrolls the content.
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (!node.matches(CLIP_SELECTOR)) continue;
    if (group === undefined) group = scrollerGroup(node) ?? undefined;
    let clip = clipRects.get(node);
    if (!clip) {
      clip = node.getBoundingClientRect();
      clipRects.set(node, clip);
    }
    if (box.top < clip.top || box.top > clip.bottom) return null;
    left = Math.max(left, clip.left);
    right = Math.min(right, clip.right);
  }
  const inset = Math.min(cornerRadius(el), (right - left) / 3, MAX_CORNER_INSET);
  const width = right - left - 2 * inset;
  if (width < MIN_WIDTH) return null;
  return { x: left + inset, y: box.top, width, ...(group ? { group } : {}) };
}

/**
 * Id shared by every surface inside the same scroller, or null when `target`
 * isn't one of the scrollers that hold surfaces. Scroll events carry the
 * scroller as their target, so this maps an event straight to its surfaces.
 */
export function scrollerGroup(target: EventTarget | null): string | null {
  if (!(target instanceof Element) || !target.matches(CLIP_SELECTOR)) return null;
  return `scroller-${elementId(target)}`;
}

function cornerRadius(el: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
}

function surfaceId(el: Element): string {
  const attr = el.getAttribute(SEASON_SURFACE_ATTR);
  if (attr == null || attr === "") return `el-${elementId(el)}`;
  const blockId = el.closest("[data-block-id]")?.getAttribute("data-block-id");
  return blockId ? `${blockId}/${attr}` : attr;
}

function elementId(el: Element): number {
  let id = elementIds.get(el);
  if (id == null) {
    nextElementId += 1;
    id = nextElementId;
    elementIds.set(el, id);
  }
  return id;
}
