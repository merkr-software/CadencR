import {
  buildNeedles,
  curvePath,
  curvePoint,
  evenHooks,
  placeBulbs,
  placeOrnaments,
  sampleCurves,
  swagThrough,
  type Bulb,
  type NeedlePaths,
  type Ornament,
  type Point,
} from "./garland-geometry";

/**
 * The whole garland as plain data: a pine garland (rope, needles, baubles,
 * berries, bows) hung along the top of the window, and a string of lights
 * draped over it. The SVG components only draw this scene.
 */

/** Colours the renderer has for baubles and bulbs (indexes in the scene refer to them). */
export const BAUBLE_COLOR_COUNT = 4;
export const BULB_COLOR_COUNT = 6;

const SEED = 24121225;
/** Pine swags: a hook every SPAN px, the first one PHASE px left of the window. */
const PINE_SPAN = 340;
const PINE_PHASE = 120;
/**
 * When the garland has to start inside the window (right of the macOS traffic
 * lights) its first hook sits this far from the left edge: just enough for the
 * bow tied there to fit, so the garland is visibly fastened instead of cut.
 */
const ATTACHED_START_X = 14;
const PINE_HOOK_Y = 6;
const PINE_SAG = 6;
/** The lights sag this far (px) below the pine between two attachment points. */
const LIGHTS_SAG = 12;
const NEEDLE_STEP = 2.4;
const BULB_SPACING = 25;
const BULB_SAMPLE_STEP = 2;
/** Widths round up to this, so dragging a window edge doesn't rebuild the scene every pixel. */
export const WIDTH_BUCKET = 16;
/** A hook this far past the window edge is already out of sight. */
const VISIBLE_MARGIN = 8;

export interface PineScene {
  /** Path data of the rope the needles are fanned around. */
  rope: string;
  needles: NeedlePaths;
  ornaments: Ornament[];
  /** Ribbon bows, tied at the hooks that are on screen. */
  bows: Point[];
}

export interface LightScene {
  wire: string;
  bulbs: Bulb[];
}

export interface GarlandScene {
  pine: PineScene;
  lights: LightScene;
}

/** Deterministic 0.85–1.12 factor, so neighbouring swags don't all sag alike. */
function sagVariation(index: number, step: number): number {
  return 0.85 + ((index * step) % 10) / 33;
}

/**
 * `attachLeft` fastens the garland to a first hook just inside the left edge —
 * for a window whose top-left corner is taken (macOS traffic lights). Otherwise
 * it comes in from beyond the edge, as if hung across the whole window.
 *
 * `scale` is the size the scene will be drawn at. The pine keeps its design
 * density, but the bulbs keep their on-screen spacing: a smaller garland gets
 * fewer twinkling bulbs instead of more of them packed closer.
 */
export function buildGarlandScene(rawWidth: number, attachLeft = false, scale = 1): GarlandScene {
  const width = Math.ceil(rawWidth / WIDTH_BUCKET) * WIDTH_BUCKET;
  const firstHookX = attachLeft ? ATTACHED_START_X : -PINE_PHASE;
  const hooks = evenHooks(width, PINE_SPAN, -firstHookX, PINE_HOOK_Y);
  const pineCurves = swagThrough(hooks, (i) => PINE_SAG * sagVariation(i, 37));
  const pineSamples = sampleCurves(pineCurves, NEEDLE_STEP);

  // The lights are attached at every hook and at the middle of every pine swag,
  // so they hug the garland there and hang lower in between.
  const attachments: Point[] = pineCurves.flatMap((curve) => [curve.from, curvePoint(curve, 0.5)]);
  attachments.push(pineCurves[pineCurves.length - 1].to);
  const lightCurves = swagThrough(attachments, (i) => LIGHTS_SAG * sagVariation(i, 53));
  const lightSamples = sampleCurves(lightCurves, BULB_SAMPLE_STEP);

  return {
    pine: {
      rope: curvePath(pineCurves),
      needles: buildNeedles(pineSamples, SEED),
      ornaments: placeOrnaments(pineSamples, hooks, BAUBLE_COLOR_COUNT, SEED + 1),
      bows: hooks.filter((hook) => hook.x > -VISIBLE_MARGIN && hook.x < width + VISIBLE_MARGIN),
    },
    lights: {
      wire: curvePath(lightCurves),
      bulbs: placeBulbs(lightSamples, hooks, BULB_SPACING / scale, BULB_COLOR_COUNT, SEED + 2),
    },
  };
}
