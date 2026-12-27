import { useEffect } from "react";
import { flushSync } from "react-dom";

/**
 * "Did this focus come from the user tabbing around?"
 *
 * `:focus-visible` can't answer that: Chromium also matches it for
 * programmatic `.focus()` when no pointer interaction preceded it, which is
 * exactly what a pane does when it restores focus to its active tab trigger on
 * mount. Hover-or-focus affordances (tooltips) would then pop open with the
 * cursor nowhere near them.
 *
 * So we watch for the keys that actually move focus. A shortcut like ⌘⇧G
 * deliberately does not count — the focus it causes is a side effect, not a
 * request to see the trigger's own tooltip.
 */
const FOCUS_NAVIGATION_KEYS = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
]);

/** Focus lands in the same task as the keydown; this is slack, not a wait. */
const NAVIGATION_WINDOW_MS = 300;

let lastNavigationAt = Number.NEGATIVE_INFINITY;
/** When Tab was pressed, until any other key or a pointer press. */
let lastTabAt = Number.NEGATIVE_INFINITY;
/** The last element Tab moved the focus to, until a pointer press. */
let tabbedElement: WeakRef<EventTarget> | null = null;

export function noteFocusNavigationKey(event: KeyboardEvent): void {
  lastTabAt = Number.NEGATIVE_INFINITY;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (!FOCUS_NAVIGATION_KEYS.has(event.key)) return;
  // Shift only reverses Tab. `Shift+Arrow`/`Shift+Home` extend a text
  // selection, which moves the caret, not focus.
  if (event.shiftKey && event.key !== "Tab") return;
  lastNavigationAt = performance.now();
  if (event.key === "Tab") lastTabAt = lastNavigationAt;
}

/** A shortcut whose whole point is to move the focus (the sidebar's ⌘⌥↑/↓) is about to. */
export function noteFocusNavigation(): void {
  lastNavigationAt = performance.now();
}

/**
 * True for the *first* focus that follows a focus-moving key, and consumed on
 * read: one keypress grants one focus its tooltip, so a later programmatic
 * focus inside the same window can't borrow the user's intent.
 */
export function focusFollowedKeyboardNavigation(): boolean {
  const followed = performance.now() - lastNavigationAt < NAVIGATION_WINDOW_MS;
  lastNavigationAt = Number.NEGATIVE_INFINITY;
  return followed;
}

/**
 * Arrows don't count: they move inside a menu or a list, whose opener stays the
 * control the user tabbed to.
 */
export function noteFocus(event: FocusEvent): void {
  if (event.target && performance.now() - lastTabAt < NAVIGATION_WINDOW_MS) {
    tabbedElement = new WeakRef(event.target);
  }
}

/** A press takes over: the focus it causes is the pointer's, whatever was typed just before. */
export function notePointerPress(): void {
  lastTabAt = Number.NEGATIVE_INFINITY;
  tabbedElement = null;
}

/**
 * Whether Tab is what last took the user to a control, and that control is
 * `element`. Unlike the question above, it can be asked at any time, and stays
 * true when a menu the element opened hands the focus back to it.
 */
export function wasTabbedTo(element: Element): boolean {
  return tabbedElement?.deref() === element;
}

/**
 * After `closed` (a popover, a card) took the focus away with it: back to
 * `target`, unless something else took it in the meantime.
 */
export function returnLostFocus(
  closed: EventTarget | null,
  target: Element | null,
  options?: FocusOptions,
): void {
  const active = document.activeElement;
  const lost =
    !active || active === document.body || (closed instanceof Node && closed.contains(active));
  if (lost && target instanceof HTMLElement && target.isConnected) target.focus(options);
}

/**
 * A pointer resting on something must not cost the user an Esc: Radix consumes
 * the key from a document listener while its bubble is mounted, so what a
 * hover opened unmounts just before, and the Esc reaches what it was meant for
 * (stop the agent, close the dialog). `active` while the pointer holds it
 * open; `close` must unmount it at once, without a closing animation.
 */
export function useCloseBeforeEscape(active: boolean, close: () => void): void {
  useEffect(() => {
    if (!active) return undefined;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") flushSync(close);
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [active, close]);
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", noteFocusNavigationKey, { capture: true });
  window.addEventListener("focus", noteFocus, { capture: true });
  window.addEventListener("pointerdown", notePointerPress, { capture: true });
  // Vite re-executes this module on every hot update; without this the
  // listeners stack up for the rest of the dev session.
  import.meta.hot?.dispose(() => {
    window.removeEventListener("keydown", noteFocusNavigationKey, { capture: true });
    window.removeEventListener("focus", noteFocus, { capture: true });
    window.removeEventListener("pointerdown", notePointerPress, { capture: true });
  });
}
