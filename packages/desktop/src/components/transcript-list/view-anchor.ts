/** Marks a mounted transcript row, with its key. */
export const ROW_KEY_ATTRIBUTE = "data-row-key";

/** Takes the heights of the rows mounted now, ahead of their resize being reported. */
export function measureMountedRows(
  list: Element,
  heights: { set: (key: string, height: number) => boolean },
): void {
  for (const row of list.children) {
    const key = row.getAttribute(ROW_KEY_ATTRIBUTE);
    const height = key === null ? 0 : row.getBoundingClientRect().height;
    if (key !== null && height > 0) heights.set(key, height);
  }
}

/**
 * Something on screen, and where it was: the element itself, then its
 * ancestors up to its row, for when the element is replaced (highlighted code,
 * a streamed paragraph) before it is looked at again.
 */
export interface ViewAnchor {
  points: readonly { element: Element; viewTop: number }[];
  /** The scroll offset the positions were read at. */
  scrollTop: number;
}

/** An element deeper than this in its row is no better an anchor than its ancestor. */
const MAX_DEPTH = 12;
/** Their insides say nothing of the transcript's layout, or cannot be read. */
const OPAQUE_TAGS = new Set(["IFRAME", "IMG", "SVG", "CANVAS", "VIDEO", "PRE", "TABLE"]);

/** Whether the element's position follows the transcript's flow. */
function flows(element: Element): boolean {
  const { position } = getComputedStyle(element);
  return !["absolute", "fixed", "sticky"].includes(position);
}

function canDescend(element: Element): boolean {
  if (OPAQUE_TAGS.has(element.tagName.toUpperCase())) return false;
  // Its own scroller moves its children without the transcript moving.
  const { overflowY } = getComputedStyle(element);
  return !["auto", "scroll", "hidden"].includes(overflowY);
}

/** The first child on screen that starts there, else the one spanning the top edge. */
function childAt(parent: Element, viewportTop: number, viewportBottom: number): Element | null {
  let spanning: Element | null = null;
  for (const child of parent.children) {
    const rect = child.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= viewportTop + 1) continue;
    if (rect.top >= viewportBottom) break;
    if (!flows(child)) continue;
    if (rect.top >= viewportTop) return child;
    spanning ??= child;
  }
  return spanning;
}

/** Whether a row can hold the reader's place: a history gap's row cannot, it is about to be replaced. */
type CanAnchor = (row: Element) => boolean;

function rowAt(
  list: Element,
  viewportTop: number,
  viewportBottom: number,
  canAnchor: CanAnchor,
): Element | null {
  let spanning: Element | null = null;
  for (const row of list.children) {
    if (!row.hasAttribute(ROW_KEY_ATTRIBUTE) || !canAnchor(row)) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= viewportTop + 1) continue;
    if (rect.top >= viewportBottom) break;
    if (rect.top >= viewportTop) return spanning ?? row;
    spanning = row;
  }
  return spanning;
}

function anchorOn(scroller: HTMLElement, elements: readonly Element[]): ViewAnchor {
  const viewportTop = scroller.getBoundingClientRect().top;
  return {
    points: elements.map((element) => ({
      element,
      viewTop: element.getBoundingClientRect().top - viewportTop,
    })),
    scrollTop: scroller.scrollTop,
  };
}

/**
 * The reader's place: what they see at the top of the view. In a reply taller
 * than the screen that is a paragraph of it, not the reply: an image loading
 * higher up in the same reply must move nothing they see.
 */
export function anchorAtTop(
  scroller: HTMLElement,
  list: Element,
  canAnchor: CanAnchor,
): ViewAnchor | null {
  const { top, bottom } = scroller.getBoundingClientRect();
  const row = rowAt(list, top, bottom, canAnchor);
  if (!row) return null;
  const path = [row];
  let current = row;
  while (path.length < MAX_DEPTH && current.getBoundingClientRect().top < top) {
    if (!canDescend(current)) break;
    const child = childAt(current, top, bottom);
    if (!child) break;
    path.unshift(child);
    current = child;
  }
  return anchorOn(scroller, path);
}

/**
 * The same anchor, read again: where what is left of it stands now is where it
 * belongs, short of `drift` px it could not be put back by.
 */
export function refreshAnchor(scroller: HTMLElement, anchor: ViewAnchor, drift = 0): ViewAnchor {
  const elements = anchor.points.map(({ element }) => element);
  const { points, scrollTop } = anchorOn(
    scroller,
    elements.filter((element) => element.isConnected),
  );
  return {
    points: points.map(({ element, viewTop }) => ({ element, viewTop: viewTop - drift })),
    scrollTop,
  };
}

/** `element`, held where it is on screen, whatever changes around it. */
export function anchorOnElement(scroller: HTMLElement, element: Element): ViewAnchor {
  const row = element.closest(`[${ROW_KEY_ATTRIBUTE}]`);
  return anchorOn(scroller, row && row !== element ? [element, row] : [element]);
}

/**
 * How far the anchor moved on screen without the reader scrolling, in px (+ is
 * down). Null once nothing of it is left in the document. `scrollTop` is where
 * scrolling took the view, which is not always where the scroller is now.
 */
export function anchorDrift(
  scroller: HTMLElement,
  anchor: ViewAnchor,
  scrollTop: number,
): number | null {
  const point = anchor.points.find(({ element }) => element.isConnected);
  if (!point) return null;
  const viewTop = point.element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  return viewTop - point.viewTop + scrollTop - anchor.scrollTop;
}

/** Whether the anchor is still where a reader reads from: the upper half of the view. */
export function anchorInView(scroller: HTMLElement, anchor: ViewAnchor): boolean {
  const element = anchor.points[0]?.element;
  if (!element?.isConnected) return false;
  const { top } = element.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return top >= view.top && top <= view.top + view.height / 2;
}
