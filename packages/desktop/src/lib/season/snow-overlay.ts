import { drawSnowScene } from "./snow-render";
import { SnowSimulation } from "./snow-simulation";
import {
  SCROLL_QUIET_S,
  SHAKE_COOLDOWN_MS,
  createScrollVelocityTracker,
  createWindowMotionTracker,
  scrollDisturbance,
  scrollShakeStrength,
  windowShakeStrength,
} from "./shake-triggers";
import { clipZone } from "./snow-shake";
import type { SeasonIntensityProfile, SeasonZoneRect } from "./snow-types";
import {
  measureSurfaces,
  scanSeasonSurfaces,
  scrollerGroup,
  type SeasonSurfaceEntry,
} from "./surfaces";

/** How often surfaces are rescanned even without DOM/scroll signals. */
const RESCAN_INTERVAL_MS = 1200;
/**
 * Minimum gap between two document-wide surface scans. Scrolling never bypasses
 * it: an unmarked viewport (a terminal, a long document) would otherwise make
 * the overlay read the geometry of every surface on every frame.
 */
const RESCAN_MIN_GAP_MS = 150;
const DPR_CAP = 2;
/**
 * The attributes that can retire, add or move a surface without touching the
 * child list: a pane losing focus, a block marked as a surface, a collapsible
 * opening. Naming them keeps the observer off the class/style/text churn of a
 * streaming transcript; the periodic rescan catches anything subtler.
 */
const SURFACE_ATTRIBUTES = [
  "data-season-surface",
  "data-season-inert",
  "data-state",
  "aria-expanded",
  "hidden",
];
/** Largest window displacement (px) fed to the flakes in one sample, so a hop to another display doesn't fling them all away. */
const MAX_NUDGE_PX = 60;

/** Size the canvas to the viewport, and the simulation with it. */
function resizeToViewport(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  sim: SnowSimulation,
): void {
  const dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sim.resize(w, h);
}

/** The last scan's surfaces, indexed by the scroller that clips them. */
function indexByGroup(entries: readonly SeasonSurfaceEntry[]): Map<string, SeasonSurfaceEntry[]> {
  const byGroup = new Map<string, SeasonSurfaceEntry[]>();
  for (const entry of entries) {
    const group = entry.rect.group;
    if (group == null) continue;
    const list = byGroup.get(group);
    if (list) list.push(entry);
    else byGroup.set(group, [entry]);
  }
  return byGroup;
}

function clampNudge(delta: number): number {
  return Math.max(-MAX_NUDGE_PX, Math.min(MAX_NUDGE_PX, delta));
}

/** The overflow values that cut a descendant's box. */
const CLIPPING_OVERFLOW = new Set(["auto", "scroll", "hidden", "clip"]);

function clipsItsChildren(element: Element): boolean {
  const style = getComputedStyle(element);
  return CLIPPING_OVERFLOW.has(style.overflowX) || CLIPPING_OVERFLOW.has(style.overflowY);
}

function boxOf(rect: DOMRect | SeasonZoneRect): SeasonZoneRect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/**
 * The viewport a scroll reaction is confined to. A scrolled element is its own
 * zone, so its neighbours keep their snow.
 *
 * The box is clipped by every ancestor that scrolls or hides its overflow, and
 * by the window: a nested scroller reports the part its parents cut away, and
 * snow thrown there would land over a header or the next pane. The document is
 * the whole window, and so is anything we cannot measure.
 */
function scrollZone(target: EventTarget | null): SeasonZoneRect | null {
  if (!(target instanceof Element)) return null;
  let zone: SeasonZoneRect | null = boxOf(target.getBoundingClientRect());
  for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (zone == null) return null;
    if (!clipsItsChildren(ancestor)) continue;
    zone = clipZone(zone, boxOf(ancestor.getBoundingClientRect()));
  }
  if (zone == null) return null;
  return clipZone(zone, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
}

interface ScrollShakes {
  /** The window itself moved: every zone goes with it. */
  window(strength: number | null, now: number): void;
  /** A scroller was thrown: only its own snow takes off, on the next frame. */
  scroll(target: EventTarget | null, strength: number | null, now: number): void;
  /** Runs the shake a scroll asked for, reading its zone at most once per frame. */
  flush(): void;
}

/**
 * Turns the two shake triggers into simulation calls, sharing one cooldown so a
 * scroll and a window drag never burst together.
 *
 * A scroll shake is deferred to the next frame: scroll events fire far more
 * often than frames, and the zone's box is a layout read worth doing once.
 */
function createScrollShakes(sim: SnowSimulation): ScrollShakes {
  let lastShakeAt = 0;
  let pending: { target: EventTarget | null; strength: number } | null = null;
  const ready = (now: number): boolean => {
    if (now - lastShakeAt <= SHAKE_COOLDOWN_MS) return false;
    lastShakeAt = now;
    return true;
  };
  return {
    window(strength, now) {
      if (strength != null && ready(now)) sim.shake(strength);
    },
    scroll(target, strength, now) {
      if (strength != null && ready(now)) pending = { target, strength };
    },
    flush() {
      if (pending == null) return;
      const { target, strength } = pending;
      pending = null;
      sim.shakeZone(scrollZone(target), strength);
    },
  };
}

/** What the overlay needs from its host: the live intensity, and where a dead frame goes. */
export interface SnowOverlayOptions {
  /**
   * Read once per frame. The sidebar reglette changes the storm while it is
   * running, and reading here is what keeps that from restarting the loop
   * (which would empty the sky on every step of a drag).
   */
  readIntensity: () => SeasonIntensityProfile;
  onError: (error: unknown) => void;
}

/**
 * Run the snow overlay on `canvas` until the returned cleanup is called: the
 * simulation steps and draws every animation frame, surfaces are rescanned
 * only when the DOM, a scroller or the viewport signals a change (layout reads
 * are throttled so a streaming transcript can't thrash), and a fast scroll or
 * a moving window shakes the snow globe.
 *
 * If a frame throws, the loop stops and `onError` gets the error — the snow
 * never dies without telling anyone.
 */
export function startSnowOverlay(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  options: SnowOverlayOptions,
): () => void {
  const sim = new SnowSimulation({ width: window.innerWidth, height: window.innerHeight });
  const measureScroll = createScrollVelocityTracker();
  const sampleWindow = createWindowMotionTracker();
  const shakes = createScrollShakes(sim);
  let surfacesDirty = true;
  let lastRescanAt = 0;
  let lastFrame = performance.now();
  let raf = 0;
  /** Last scan's surfaces by scroller, and the one that moved since the last frame. */
  let entriesByGroup = new Map<string, SeasonSurfaceEntry[]>();
  let movedGroup: string | null = null;

  const resizeCanvas = (): void => resizeToViewport(canvas, ctx, sim);
  resizeCanvas();

  const markSurfacesDirty = (): void => {
    surfacesDirty = true;
  };

  // A scroller that holds surfaces is re-measured every frame while it moves, so
  // the snow rides along; a hard one is shaken off instead. A viewport holding no
  // surface — a terminal, a plain document — only marks the next throttled scan.
  const onScroll = (event: Event): void => {
    const now = performance.now();
    const group = scrollerGroup(event.target);
    if (group != null && entriesByGroup.has(group)) movedGroup = group;
    const velocity = measureScroll(event, now);
    if (velocity != null) {
      shakes.scroll(event.target, scrollShakeStrength(velocity), now);
      const disturbance = scrollDisturbance(velocity);
      if (disturbance != null && group != null) {
        sim.disturbGroup(group, disturbance.strength, disturbance.share, SCROLL_QUIET_S);
      }
    }
    markSurfacesDirty();
  };

  const followWindow = (now: number): void => {
    const motion = sampleWindow(now);
    if (motion == null) return;
    sim.nudge(clampNudge(motion.dx), clampNudge(motion.dy));
    shakes.window(windowShakeStrength(motion.speed), now);
  };

  const renderFrame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (movedGroup != null)
      sim.setScrollerSurfaces(movedGroup, measureSurfaces(entriesByGroup.get(movedGroup) ?? []));
    movedGroup = null;
    if (surfacesDirty && now - lastRescanAt > RESCAN_MIN_GAP_MS) {
      lastRescanAt = now;
      const entries = scanSeasonSurfaces();
      entriesByGroup = indexByGroup(entries);
      sim.setSurfaces(entries.map((entry) => entry.rect));
      surfacesDirty = false;
    }
    followWindow(now);
    shakes.flush();
    sim.setIntensity(options.readIntensity());
    sim.step(dt);
    drawSnowScene(ctx, sim, window.innerWidth, window.innerHeight);
  };

  const loop = (now: number): void => {
    try {
      renderFrame(now);
    } catch (error) {
      // Nothing will draw again: release the timer, the observer and the listeners.
      stop();
      options.onError(error);
      return;
    }
    raf = requestAnimationFrame(loop);
  };

  const observer = new MutationObserver(markSurfacesDirty);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: SURFACE_ATTRIBUTES,
  });
  const rescanTimer = setInterval(markSurfacesDirty, RESCAN_INTERVAL_MS);
  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("resize", markSurfacesDirty);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  raf = requestAnimationFrame(loop);

  /** Safe to call twice: the error path and the effect cleanup both stop the overlay. */
  const stop = (): void => {
    cancelAnimationFrame(raf);
    clearInterval(rescanTimer);
    observer.disconnect();
    window.removeEventListener("resize", resizeCanvas);
    window.removeEventListener("resize", markSurfacesDirty);
    window.removeEventListener("scroll", onScroll, { capture: true });
  };

  return stop;
}
