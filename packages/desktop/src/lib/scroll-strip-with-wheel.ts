import type { WheelEvent } from "react";

/**
 * Lets a plain mouse wheel move a one-line strip that overflows sideways. For
 * strips that hide their scrollbar: drawn over a line this low, it takes the
 * clicks meant for the lower half of what it covers.
 */
export function scrollStripWithWheel(event: WheelEvent<HTMLElement>): void {
  if (event.deltaX !== 0) return;
  event.currentTarget.scrollLeft += event.deltaY;
}
