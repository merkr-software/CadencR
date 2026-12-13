import type { Item, TooltipHandler } from "vega";
import { TOOLTIP_SURFACE_CLASS } from "@/components/ui/tooltip";
import { formatChartNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";

/**
 * Chart tooltips drawn like the app's own (the tooltip surface and its theme
 * material) instead of the browser's `title` tooltip Vega falls back to.
 * One element per chart, attached to `document.body` on show so it is never
 * clipped by the conversation and stays above the fullscreen dialog.
 */

const OFFSET = 12;
const EDGE = 8;
const MAX_TEXT = 160;
/** Vega-Lite (and vega-tooltip) treat these keys as the tooltip's header and image. */
const TITLE_KEY = "title";
const SKIPPED_KEYS = new Set(["image"]);
/**
 * A number as Vega-Lite hands it over: it compiles a quantitative tooltip
 * field to `format(value, "")`, plain digits with d3's minus sign (U+2212).
 * Leading zeros mark an identifier ("007"), not a quantity.
 */
const NUMERIC_TEXT = /^[-\u2212]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/;

export interface TooltipEntry {
  key: string;
  value: string;
}

export interface TooltipContent {
  title?: string;
  entries: TooltipEntry[];
}

function truncate(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/**
 * One tooltip value as display text: numbers, and the plain numeric text
 * Vega-Lite formats them to, grouped and rounded for reading.
 */
export function formatTooltipValue(value: unknown, locale: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatChartNumber(value, locale);
  if (value instanceof Date) return value.toLocaleString(locale);
  if (typeof value === "string") {
    // Already formatted text ("12.3%", "Jan 05, 2024") is shown as is.
    if (!NUMERIC_TEXT.test(value)) return truncate(value);
    return formatChartNumber(Number(value.replace("\u2212", "-")), locale);
  }
  if (typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return truncate(JSON.stringify(value) ?? String(value));
  } catch {
    // A cyclic datum cannot be serialized: name its kind rather than drop the row.
    return `[${typeof value}]`;
  }
}

/**
 * What a Vega tooltip value shows: an object lists its fields (a `title`
 * field becomes the header), anything else is a single line.
 */
export function tooltipContent(value: unknown, locale: string): TooltipContent | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "object" || Array.isArray(value) || value instanceof Date) {
    return { title: formatTooltipValue(value, locale), entries: [] };
  }
  const content: TooltipContent = { entries: [] };
  for (const [key, field] of Object.entries(value)) {
    if (key === TITLE_KEY) content.title = formatTooltipValue(field, locale);
    else if (!SKIPPED_KEYS.has(key))
      content.entries.push({ key, value: formatTooltipValue(field, locale) });
  }
  return content.title === undefined && content.entries.length === 0 ? null : content;
}

/** The mark's own color, for the swatch beside the header. */
function itemColor(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const { fill, stroke } = item as { fill?: unknown; stroke?: unknown };
  const color = typeof fill === "string" && fill !== "transparent" ? fill : stroke;
  return typeof color === "string" && color !== "transparent" ? color : undefined;
}

function swatch(doc: Document, color: string): HTMLElement {
  const dot = doc.createElement("span");
  dot.className = "size-2 shrink-0 rounded-[2px]";
  dot.style.background = color;
  return dot;
}

/** The header (swatch and title) when there is a title, then the fields as a key/value grid. */
function renderContent(doc: Document, root: HTMLElement, content: TooltipContent, color?: string) {
  const children: HTMLElement[] = [];
  // The mark's color leads the header, or the first field (in its own column) when there is none.
  let lead = color === undefined ? undefined : swatch(doc, color);
  if (content.title !== undefined) {
    const header = doc.createElement("div");
    header.className = "flex items-center gap-1.5 font-medium text-popover-foreground";
    if (lead) header.append(lead);
    header.append(content.title);
    children.push(header);
    lead = undefined;
  }
  if (content.entries.length > 0) {
    const grid = doc.createElement("div");
    grid.className = lead
      ? "grid grid-cols-[auto_auto_auto] items-center gap-x-1.5 gap-y-0.5"
      : "grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5";
    content.entries.forEach((entry, index) => {
      if (lead) grid.append(index === 0 ? lead : doc.createElement("span"));
      const key = doc.createElement("span");
      key.className = lead ? "mr-1.5 text-muted-foreground" : "text-muted-foreground";
      key.textContent = entry.key;
      const value = doc.createElement("span");
      value.className = "text-right font-medium text-popover-foreground tabular-nums";
      value.textContent = entry.value;
      grid.append(key, value);
    });
    children.push(grid);
  }
  root.replaceChildren(...children);
}

/** Where the pointer is: Vega passes mouse and pointer events, and touch events on touch screens. */
function pointerOf(event: Event): { clientX: number; clientY: number } | null {
  if ("clientX" in event && typeof event.clientX === "number" && "clientY" in event) {
    return { clientX: event.clientX, clientY: Number(event.clientY) };
  }
  const touch = "touches" in event ? (event as TouchEvent).touches[0] : undefined;
  return touch ? { clientX: touch.clientX, clientY: touch.clientY } : null;
}

interface Size {
  width: number;
  height: number;
}

function place(root: HTMLElement, event: { clientX: number; clientY: number }, box: Size) {
  const view = root.ownerDocument.defaultView;
  const width = view?.innerWidth ?? Number.POSITIVE_INFINITY;
  const height = view?.innerHeight ?? Number.POSITIVE_INFINITY;
  let left = event.clientX + OFFSET;
  let top = event.clientY + OFFSET;
  if (left + box.width > width - EDGE) left = Math.max(EDGE, event.clientX - OFFSET - box.width);
  if (top + box.height > height - EDGE) top = Math.max(EDGE, event.clientY - OFFSET - box.height);
  root.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

export interface ChartTooltip {
  handler: TooltipHandler;
  /** Removes the element and its listeners; call with the view's `finalize()`. */
  destroy: () => void;
}

/** What is on screen: Vega repeats the same item and value on every pointer move. */
interface Shown {
  item: Item | null;
  value: unknown;
  locale: string;
  size: Size;
}

const SCROLL_LISTENER = { capture: true, passive: true } as const;

function createRoot(doc: Document): HTMLElement {
  const root = doc.createElement("div");
  root.setAttribute("role", "tooltip");
  root.dataset.slot = "tooltip-content";
  root.className = cn(
    TOOLTIP_SURFACE_CLASS,
    "fixed left-0 top-0 flex max-w-xs flex-col gap-1 leading-snug",
  );
  return root;
}

/**
 * A themed tooltip handler for the Vega view rendered into `container`
 * (`view.tooltip(handler)`). `locale` is read at each show, so a language
 * change needs no new view. While shown, it hides when the page scrolls,
 * loses focus or is hidden, and when the pointer leaves the chart (a chart in
 * a hidden workspace stays mounted).
 */
export function createVegaTooltip(container: HTMLElement, locale: () => string): ChartTooltip {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const root = createRoot(doc);
  let shown: Shown | null = null;

  const onVisibilityChange = () => {
    if (doc.visibilityState === "hidden") hide();
  };
  function hide() {
    if (!shown) return;
    shown = null;
    root.remove();
    view?.removeEventListener("scroll", hide, SCROLL_LISTENER);
    view?.removeEventListener("blur", hide);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    container.removeEventListener("pointerleave", hide);
  }
  function listenWhileShown() {
    if (shown) return;
    view?.addEventListener("scroll", hide, SCROLL_LISTENER);
    view?.addEventListener("blur", hide);
    doc.addEventListener("visibilitychange", onVisibilityChange);
    container.addEventListener("pointerleave", hide);
  }
  // Last in the body: above anything opened since (the fullscreen dialog).
  const keepOnTop = () => {
    if (root.parentNode !== doc.body || root.nextSibling !== null) doc.body.append(root);
  };

  const handler: TooltipHandler = (_handler, event, item, value) => {
    const pointer = event ? pointerOf(event) : null;
    const current = locale();
    if (shown?.item === item && shown.value === value && shown.locale === current && pointer) {
      // The same mark under a moving pointer: follow it, no rebuild or measure.
      keepOnTop();
      place(root, pointer, shown.size);
      return;
    }
    const content = pointer ? tooltipContent(value, current) : null;
    if (!content || !pointer) {
      hide();
      return;
    }
    renderContent(doc, root, content, itemColor(item));
    keepOnTop();
    listenWhileShown();
    const box = root.getBoundingClientRect();
    shown = { item, value, locale: current, size: { width: box.width, height: box.height } };
    place(root, pointer, shown.size);
  };
  return { handler, destroy: hide };
}
