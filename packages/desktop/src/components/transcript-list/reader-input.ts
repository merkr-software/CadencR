import { isAutoScrollPinSuppressed } from "@/lib/agent-scroll-suppression";
import { ROW_KEY_ATTRIBUTE } from "./view-anchor";

/** The reader's own input: whatever was moving or holding the view lets go. */
const READER_INPUT = ["wheel", "touchmove", "pointerdown", "keydown", "click"] as const;

/** What a click unfolds or folds. A menu or dialog it opens changes no row. */
const TOGGLE_SELECTOR = "[aria-expanded]:not([aria-haspopup]), summary";
const CONTROL_SELECTOR = "button, [role='button'], summary";
const ROW_SELECTOR = `[${ROW_KEY_ATTRIBUTE}]`;

/** What the reader acts on in a row, and whether that folds or unfolds it now. */
export interface ReaderAction {
  element: Element;
  toggles: boolean;
}

/** The transcript the reader last acted in: the change they asked for is in this one. */
let lastActedIn: Element | null = null;

/**
 * Hears the reader's input in `scroller`, before whatever it changes in the
 * layout. `onInput` is given what they act on, or null for a scroll.
 */
export function listenToReader(
  scroller: HTMLElement,
  onInput: (action: ReaderAction | null) => void,
  signal: AbortSignal,
): void {
  const options = { passive: true, capture: true, signal };
  const forget = (): void => {
    if (lastActedIn === scroller) lastActedIn = null;
  };
  const heard = (event: Event): void => {
    const action = actedOn(event);
    if (action) lastActedIn = scroller;
    onInput(action);
  };
  for (const type of READER_INPUT) scroller.addEventListener(type, heard, options);
  const elsewhere = (event: Event): void => {
    if (worksControlOutsideRows(event)) forget();
  };
  document.addEventListener("click", elsewhere, options);
  signal.addEventListener("abort", forget, { once: true });
}

/** Whether the change being announced (`suppressAutoScrollPin`) was asked for in `scroller`. */
export function askedIn(scroller: HTMLElement): boolean {
  return lastActedIn === scroller && isAutoScrollPinSuppressed();
}

function actedOn({ type, target }: Event): ReaderAction | null {
  if (type === "wheel" || type === "touchmove" || !(target instanceof Element)) return null;
  const toggle = target.closest(TOGGLE_SELECTOR);
  const element = toggle ?? target;
  if (!element.closest(ROW_SELECTOR)) return null;
  return { element, toggles: toggle !== null && type === "click" };
}

/** What unfolds after such a click was asked for there: a card of another pane, a panel. */
function worksControlOutsideRows({ target }: Event): boolean {
  if (!(target instanceof Element) || target.closest(ROW_SELECTOR)) return false;
  return target.closest(CONTROL_SELECTOR) !== null;
}
