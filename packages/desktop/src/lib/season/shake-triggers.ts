/**
 * What shakes the snow globe: a fast scroll or dragging the window around.
 * Both are reduced to a speed in px/s here; the overlay turns that into a
 * `SnowSimulation.shake()` strength.
 */

/** Scroll velocity (px/s) above which the snow-globe shake triggers. */
const SCROLL_SHAKE_THRESHOLD_PX_S = 2200;
/** Scroll velocity (px/s) that shakes at full strength. */
const SCROLL_SHAKE_FULL_PX_S = 5000;
/** Window drag speed (px/s) above which the snow-globe shake triggers. */
const WINDOW_SHAKE_THRESHOLD_PX_S = 450;
/** Window drag speed (px/s) that shakes at full strength. */
const WINDOW_SHAKE_FULL_PX_S = 3500;
/** A position change older than this counts as a fresh start, not a slow drag. */
const MAX_MOVE_INTERVAL_MS = 50;

/** Scroll speed (px/s) from which the snow on the scrolled content starts to be shaken off. */
const SCROLL_DISTURB_THRESHOLD_PX_S = 450;
/** Scroll speed (px/s) at which all of it is shaken off. */
const SCROLL_DISTURB_FULL_PX_S = 2200;

/** Minimum delay between two shake triggers. */
export const SHAKE_COOLDOWN_MS = 700;
/** How long (s) the scrolled content stays shut to new snow after the last hard scroll event. */
export const SCROLL_QUIET_S = 0.3;

export interface ScrollDisturbance {
  /** How violently the shaken-off snow is thrown (0–1). */
  strength: number;
  /** Share of the snow on the scrolled content that comes off (0–1). */
  share: number;
}

export function scrollShakeStrength(velocityPxPerS: number): number | null {
  if (velocityPxPerS <= SCROLL_SHAKE_THRESHOLD_PX_S) return null;
  return Math.min(1, velocityPxPerS / SCROLL_SHAKE_FULL_PX_S);
}

/**
 * How hard a scroll at this speed knocks the snow off the content it moves, or
 * null when it is gentle enough for the snow to ride along. Faster scrolls throw
 * more of it.
 */
export function scrollDisturbance(velocityPxPerS: number): ScrollDisturbance | null {
  if (velocityPxPerS <= SCROLL_DISTURB_THRESHOLD_PX_S) return null;
  const span = SCROLL_DISTURB_FULL_PX_S - SCROLL_DISTURB_THRESHOLD_PX_S;
  const t = Math.min(1, (velocityPxPerS - SCROLL_DISTURB_THRESHOLD_PX_S) / span);
  return { strength: 0.2 + 0.4 * t, share: 0.45 + 0.55 * t };
}

export function windowShakeStrength(speedPxPerS: number): number | null {
  if (speedPxPerS <= WINDOW_SHAKE_THRESHOLD_PX_S) return null;
  return Math.min(1, speedPxPerS / WINDOW_SHAKE_FULL_PX_S);
}

/**
 * Returns a function that turns scroll events into a velocity (px/s), tracking
 * each scroller's previous position separately. Null when the event target
 * isn't a scroller we can measure.
 */
export function createScrollVelocityTracker(): (event: Event, nowMs: number) => number | null {
  const positions = new WeakMap<EventTarget, number>();
  const times = new WeakMap<EventTarget, number>();
  return (event, nowMs) => {
    const target = event.target;
    if (target == null) return null;
    const position =
      target === document
        ? window.scrollY
        : target instanceof HTMLElement
          ? target.scrollTop
          : null;
    if (position == null) return null;
    const previousPosition = positions.get(target) ?? position;
    const previousTime = times.get(target) ?? nowMs;
    positions.set(target, position);
    times.set(target, nowMs);
    return (Math.abs(position - previousPosition) / Math.max(1, nowMs - previousTime)) * 1000;
  };
}

export interface WindowMotion {
  /** Screen-space displacement since the previous reported motion (px). */
  dx: number;
  dy: number;
  /** Speed of that displacement (px/s). */
  speed: number;
}

interface WindowPosition {
  x: number;
  y: number;
}

function readWindowPosition(): WindowPosition {
  return { x: window.screenX, y: window.screenY };
}

/**
 * Returns a per-frame sampler of the window's screen position. It reports a
 * motion only on frames where the position changed — the OS can deliver
 * position updates every other frame, so the speed is measured against the
 * previous change, not the previous frame.
 */
export function createWindowMotionTracker(
  read: () => WindowPosition = readWindowPosition,
): (nowMs: number) => WindowMotion | null {
  let last = read();
  let lastChangeMs: number | null = null;
  return (nowMs) => {
    const position = read();
    const dx = position.x - last.x;
    const dy = position.y - last.y;
    if (dx === 0 && dy === 0) return null;
    last = position;
    const interval = lastChangeMs == null ? MAX_MOVE_INTERVAL_MS : nowMs - lastChangeMs;
    lastChangeMs = nowMs;
    const elapsed = Math.min(MAX_MOVE_INTERVAL_MS, Math.max(1, interval));
    return { dx, dy, speed: (Math.hypot(dx, dy) / elapsed) * 1000 };
  };
}
