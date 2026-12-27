import { PANE_GAP, type PaneRect, type StripGeometry } from "./pane-geometry";

/** Where the plan starts in its area: its margin, and the line that names the screen above it. */
const PLAN_LEFT = 16;
const PLAN_TOP = 32;
const PLAN_BOTTOM = 16;
/** The place after the last one, where the next agent goes. */
const NEXT_PLACE_WIDTH = 44;
const NEXT_PLACE_GAP = 6;

const MIN_SCALE = 0.34;
const MAX_SCALE_X = 0.8;
const MAX_SCALE_Y = 0.84;
/** Taller than wide: a card must hold its title and a few lines. */
const STRETCH = 1.55;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A grid drawn small: every place of the strip, and what the screen shows of it. */
export interface PlanGeometry {
  cards: readonly PaneRect[];
  /** The part on screen before any scroll. */
  screen: Box;
  next: Box;
  /** How many are on screen, and how many come by scrolling. */
  onScreen: number;
  beyond: number;
  width: number;
}

/** The strip at the size of the area: the same places, whatever the zoom. */
export function computePlan(
  strip: StripGeometry,
  area: { width: number; height: number },
): PlanGeometry {
  const room = Math.max(0, area.height - PLAN_TOP - PLAN_BOTTOM);
  const across = area.width - 2 * PLAN_LEFT - NEXT_PLACE_WIDTH - NEXT_PLACE_GAP;
  const fit = Math.min(across / strip.contentWidth, room / strip.height, MAX_SCALE_X);
  const scaleX = Math.max(MIN_SCALE, fit);
  const scaleY = Math.min(room / strip.height, scaleX * STRETCH, MAX_SCALE_Y);
  const place = ({ left, top, width, height }: Box): Box => ({
    left: Math.round(PLAN_LEFT + left * scaleX),
    top: Math.round(PLAN_TOP + top * scaleY),
    width: Math.round(width * scaleX),
    height: Math.round(height * scaleY),
  });
  const beyond = strip.panes.filter((pane) => pane.left + pane.width > strip.width).length;
  const next = place({ ...strip, left: strip.contentWidth, top: PANE_GAP, width: 0 });
  return {
    cards: strip.panes.map((pane) => ({ id: pane.id, ...place(pane) })),
    screen: place({ left: 0, top: 0, width: strip.width, height: strip.height }),
    next: {
      ...next,
      left: next.left + NEXT_PLACE_GAP,
      width: NEXT_PLACE_WIDTH,
      height: Math.round((strip.height - 2 * PANE_GAP) * scaleY),
    },
    onScreen: strip.panes.length - beyond,
    beyond,
    width: next.left + NEXT_PLACE_GAP + NEXT_PLACE_WIDTH + PLAN_LEFT,
  };
}
