import { findGuideAnchor } from "@/lib/guides/guide-anchor";
import type { GuideAnchorId } from "@/lib/guides/guide-types";

/** The interface mutates on every streamed word: look again at most this often. */
const MUTATION_THROTTLE_MS = 100;
/** Safety net for what moves an element without saying so. */
const POLL_MS = 500;

/**
 * Reports the visible element of an anchor and where it is, now and after
 * anything that may have moved, hidden or replaced it. Only runs while a guide
 * plays. Returns how to stop.
 */
export function watchGuideAnchor(
  id: GuideAnchorId,
  onChange: (element: HTMLElement | null, rect: DOMRect | null) => void,
): () => void {
  let frame: number | null = null;
  let throttle: number | null = null;
  let current: HTMLElement | null = null;
  const check = (): void => {
    const element = findGuideAnchor(id);
    current = element;
    onChange(element, element?.getBoundingClientRect() ?? null);
  };
  const nextFrame = (): void => {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      check();
    });
  };
  const soon = (): void => {
    throttle ??= window.setTimeout(() => {
      throttle = null;
      nextFrame();
    }, MUTATION_THROTTLE_MS);
  };
  /** A transcript that scrolls beside the element does not move it. */
  const onScroll = ({ target }: Event): void => {
    if (!current || !(target instanceof Node) || target.contains(current)) nextFrame();
  };
  const observer = new MutationObserver(soon);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  const events = ["transitionend", "animationend"] as const;
  for (const name of events) document.addEventListener(name, nextFrame, true);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", nextFrame);
  const poll = window.setInterval(check, POLL_MS);
  check();
  return () => {
    observer.disconnect();
    for (const name of events) document.removeEventListener(name, nextFrame, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", nextFrame);
    window.clearInterval(poll);
    if (throttle !== null) window.clearTimeout(throttle);
    if (frame !== null) cancelAnimationFrame(frame);
  };
}
