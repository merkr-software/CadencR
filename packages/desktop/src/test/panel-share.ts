/** The inline `flex-grow` of a panel, 0 before react-resizable-panels sizes it. */
function flexGrow(panel: Element): number {
  return panel instanceof HTMLElement ? Number.parseFloat(panel.style.flexGrow) || 0 : 0;
}

/**
 * The share of its group a resizable panel takes, from 0 to 1, as a browser
 * lays it out: the panel's `flex-grow` over the sum of its group's. The library
 * writes fractions whose sum is only close to 1. Null before the first layout.
 */
export function panelShare(panel: HTMLElement): number | null {
  const siblings = Array.from(panel.parentElement?.children ?? []);
  const total = siblings
    .filter((element) => element.hasAttribute("data-panel"))
    .reduce((sum, element) => sum + flexGrow(element), 0);
  return total > 0 ? flexGrow(panel) / Math.max(total, 1) : null;
}
