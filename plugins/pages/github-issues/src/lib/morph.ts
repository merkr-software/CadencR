import { flushSync } from "react-dom";

/** The one name both a row's title and the opened page's title carry. */
export const SUBJECT = { viewTransitionName: "subject" } as const;

/**
 * Applies `change` while the title travels between the list and the page it
 * opens. At once for someone who asked for less motion.
 */
export function morph(change: () => void): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") {
    change();
    return;
  }
  const { ready } = document.startViewTransition(() => flushSync(change));
  // The browser gives up on the movement when the page is not drawn, such as behind a
  // dialog of CadencR. The change itself is made all the same: nothing is lost.
  ready.catch(() => undefined);
}
