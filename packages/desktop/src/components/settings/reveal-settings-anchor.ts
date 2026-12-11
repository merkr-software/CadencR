const FLASH_ATTRIBUTE = "data-settings-flash";
const FLASH_MS = 1600;
const timers = new WeakMap<Element, number>();
/** How long a revealed anchor follows the page while its groups finish loading. */
const SETTLE_MS = 2000;
const USER_SCROLL_EVENTS = ["wheel", "touchstart", "pointerdown"] as const;
const settling = new WeakMap<Element, () => void>();

/**
 * Scrolls a setting's anchor into view and outlines it for a moment, so a
 * search result or deep link shows *which* group it meant, not just a page
 * scrolled somewhere. The anchor is looked up inside `root` (the settings
 * page), never document-wide: app chrome can share a setting's id. Returns
 * false when the page doesn't render that anchor (an option that doesn't apply
 * on this platform), leaving the caller to show the page's top instead.
 */
export function revealSettingsAnchor(id: string, root: ParentNode): boolean {
  const element = findAnchor(id, root);
  if (!element) return false;
  element.scrollIntoView({ block: "start" });
  window.clearTimeout(timers.get(element));
  // Restart the animation when the same anchor is revealed twice in a row.
  element.removeAttribute(FLASH_ATTRIBUTE);
  void element.getBoundingClientRect();
  element.setAttribute(FLASH_ATTRIBUTE, "");
  timers.set(
    element,
    window.setTimeout(() => element.removeAttribute(FLASH_ATTRIBUTE), FLASH_MS),
  );
  return true;
}

/** Shows a settings target: its anchor when there is one and it renders, else the page's top. */
export function showSettingsTarget(main: HTMLElement, anchor: string | null): void {
  stopSettling(main);
  if (anchor && revealSettingsAnchor(anchor, main)) followWhileSettling(anchor, main);
  else main.scrollTop = 0;
}

/** Stops following an anchor in `main`, when the page goes away before it settled. */
export function stopSettling(main: HTMLElement): void {
  settling.get(main)?.();
}

function findAnchor(id: string, root: ParentNode): Element | null {
  return root.querySelector(`[id="${id.replace(/["\\]/g, "\\$&")}"]`);
}

/**
 * Groups above or below the anchor still loading change the page's height
 * after the first scroll: a page too short to bring the anchor to the top
 * leaves it lower, and content growing above pushes it down. Keep it at the
 * top while the page settles, until the user scrolls or touches the page.
 */
function followWhileSettling(anchor: string, main: HTMLElement): void {
  // Loading groups change the DOM (their content can replace the page's
  // wrapper, and the anchor with it), so watch the whole subtree and look the
  // anchor up again each time. The callback already runs once per batch of
  // changes; no animation frame, which a window not painting yet would hold
  // back.
  const observer = new MutationObserver(() => {
    findAnchor(anchor, main)?.scrollIntoView({ block: "start" });
  });
  const stop = (): void => {
    observer.disconnect();
    window.clearTimeout(timer);
    for (const type of USER_SCROLL_EVENTS) main.removeEventListener(type, stop);
    window.removeEventListener("keydown", stop);
    settling.delete(main);
  };
  const timer = window.setTimeout(stop, SETTLE_MS);
  for (const type of USER_SCROLL_EVENTS) main.addEventListener(type, stop, { passive: true });
  window.addEventListener("keydown", stop);
  observer.observe(main, { childList: true, subtree: true, characterData: true });
  settling.set(main, stop);
}
