/** The tabs of an interface that opens (`interface-opening.ts`). */

export interface ClosedTab {
  /** Its place in the strip, which orders the wake. */
  index: number;
  rect: DOMRect;
  /** It was disabled: it waited for the first message. */
  asleep: boolean;
}

const TAB_BARS = ":is([data-pane-tab-strip], .phone-tab-bar)";

/** The pane tabs under `shell`, in order. */
export function tabTriggers(shell: HTMLElement): HTMLElement[] {
  return [...shell.querySelectorAll<HTMLElement>(`${TAB_BARS} [data-feature-tab-kind]`)];
}

interface TabFlight {
  /** The tab's double: the strips clip what leaves them, so it is drawn above. */
  ghost: HTMLElement;
  start: { left: number; top: number; width: number };
  path: Keyframe[];
  /** Its name, when the pane it lands in is too narrow to show it. */
  lostLabel: HTMLElement | null;
}

/** From where the tab was to where it lands, looking like the tab it becomes. */
export function tabFlight(tab: HTMLElement, from: DOMRect, to: DOMRect): TabFlight {
  const ghost = document.createElement("div");
  ghost.dataset.openingTab = "";
  const look = getComputedStyle(tab);
  Object.assign(ghost.style, {
    font: look.font,
    borderRadius: look.borderRadius,
    gap: look.columnGap,
    height: `${to.height}px`,
    paddingLeft: look.paddingLeft,
  });
  const icon = tab.querySelector<HTMLElement | SVGElement>("svg, span[aria-hidden]");
  if (icon) ghost.append(copyAtSize(icon));
  const label = tab.querySelector<HTMLElement>("[data-tab-label]");
  const labelCopy = label?.cloneNode(true);
  if (labelCopy) ghost.append(labelCopy);
  return {
    ghost,
    start: { left: to.left, top: to.top, width: to.width },
    path: [
      {
        transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`,
        width: `${from.width}px`,
      },
      { transform: "none", width: `${to.width}px` },
    ],
    lostLabel: label && isClipped(label) && labelCopy instanceof HTMLElement ? labelCopy : null,
  };
}

/** The strip sizes its icons: away from it, the copy keeps the size they have there. */
function copyAtSize(icon: HTMLElement | SVGElement): Node {
  const copy = icon.cloneNode(true);
  const { width, height } = icon.getBoundingClientRect();
  if (copy instanceof HTMLElement || copy instanceof SVGElement) {
    Object.assign(copy.style, { width: `${width}px`, height: `${height}px`, flexShrink: "0" });
  }
  return copy;
}

/** A narrow pane keeps a tab's name for screen readers only, in one pixel. */
function isClipped(label: HTMLElement): boolean {
  return label.getBoundingClientRect().width <= 1;
}
