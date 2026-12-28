import type { GuideAnchorId } from "./guide-types";

const ANCHOR_ATTRIBUTE = "data-guide-anchor";

export type GuideAnchor = { [ANCHOR_ATTRIBUTE]: GuideAnchorId };

/** Spread on the element a guide's step explains. Costs nothing until a guide looks for it. */
export function guideAnchor(id: GuideAnchorId): GuideAnchor {
  return { [ANCHOR_ATTRIBUTE]: id };
}

/**
 * The element of `id` the user can see. Recent conversations stay mounted while
 * hidden, so the first match may well be in one of them.
 */
export function findGuideAnchor(id: GuideAnchorId): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(`[${ANCHOR_ATTRIBUTE}="${id}"]`);
  for (const element of candidates) if (isOnScreen(element)) return element;
  return null;
}

function isOnScreen(element: HTMLElement): boolean {
  if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const { width, height, left, right, top, bottom } = element.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  return right > 0 && bottom > 0 && left < window.innerWidth && top < window.innerHeight;
}
