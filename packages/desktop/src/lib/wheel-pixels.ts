/** A wheel "line" in pixels, for the browsers and mice that report lines. */
const WHEEL_LINE_PX = 16;

/**
 * A wheel delta in pixels. Browsers report lines (Firefox) or pages as readily
 * as pixels, and treating a 3-line scroll as 3px would leave a forwarded wheel
 * feeling dead.
 */
export function wheelPixels(delta: number, deltaMode: number, viewportHeight: number): number {
  if (deltaMode === 1) return delta * WHEEL_LINE_PX;
  if (deltaMode === 2) return delta * viewportHeight;
  return delta;
}
