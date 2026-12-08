import type {
  SeasonSurfaceRect,
  SeasonZoneRect,
  SnowFlake,
  SnowFlakeSeed,
  SnowMound,
} from "./snow-types";

/**
 * The snow-globe easter egg, apart from the simulation that runs it: how hard a
 * shake is, what it is allowed to throw, and how long the flakes it throws keep
 * swirling.
 *
 * Nothing here touches the simulation state directly. The zone predicates and
 * the drift lifting are what turn "a shake" into "a shake of this pane", which
 * is why scrolling one scroll area no longer empties its neighbours.
 */

/** Chance a flake thrown up by a shake settles on the nearest surface. */
export const LIFTED_STICK_CHANCE = 0.85;

/** How long (s) the flakes a shake throws up keep swirling, at full strength. */
const SWIRL_BASE_S = 0.7;
const SWIRL_SPAN_S = 1.1;

/** A shake never throws at less than this, so a light one still reads as a shake. */
export function clampShakeStrength(strength: number): number {
  return Math.min(1, Math.max(0.15, strength));
}

export function shakeSwirlSeconds(strength: number): number {
  return SWIRL_BASE_S + strength * SWIRL_SPAN_S;
}

/** A drift belongs to a zone when its box edge sits inside it horizontally and vertically. */
export function zoneHoldsMound(zone: SeasonZoneRect, rect: SeasonSurfaceRect): boolean {
  if (rect.y < zone.y || rect.y > zone.y + zone.height) return false;
  return rect.x + rect.width >= zone.x && rect.x <= zone.x + zone.width;
}

export function zoneHoldsPoint(zone: SeasonZoneRect, x: number, y: number): boolean {
  return x >= zone.x && x <= zone.x + zone.width && y >= zone.y && y <= zone.y + zone.height;
}

/**
 * The part of a zone that a clipping box actually shows. A nested scroller's
 * own box includes whatever its ancestors cut away, and throwing snow there
 * would paint flakes over a neighbouring header or pane.
 */
export function clipZone(zone: SeasonZoneRect, clip: SeasonZoneRect): SeasonZoneRect | null {
  const left = Math.max(zone.x, clip.x);
  const top = Math.max(zone.y, clip.y);
  const right = Math.min(zone.x + zone.width, clip.x + clip.width);
  const bottom = Math.min(zone.y + zone.height, clip.y + clip.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Throw the flakes already in the air, the ones the zone holds: a shake lifts
 * the drifts around them, and flakes passing through must swirl with them or the
 * zone reads as half shaken.
 */
export function throwLooseFlakes(
  flakes: readonly SnowFlake[],
  zone: SeasonZoneRect | null,
  swirlSeconds: number,
  strength: number,
  random: () => number,
): void {
  const kick = 480 * strength;
  const lift = 400 * strength;
  for (const flake of flakes) {
    if (zone != null && !zoneHoldsPoint(zone, flake.x, flake.y)) continue;
    flake.swirl = Math.max(flake.swirl, swirlSeconds);
    flake.vx += (random() - 0.5) * kick;
    flake.vy += (random() - 0.5) * lift;
  }
}

/**
 * Turn `share` of a drift into airborne flakes thrown at `strength`, and leave
 * the rest of the drift standing. `swirl` is how long the thrown flakes keep the
 * snow-globe physics, so the shake stays where it was asked to happen.
 */
export function liftDrift(
  mound: SnowMound,
  strength: number,
  share: number,
  swirl: number,
  spawn: (seed: SnowFlakeSeed) => void,
  random: () => number,
): void {
  for (let column = 0; column < mound.heights.length; column++) {
    const height = mound.heights[column];
    const lifted = height * share;
    if (lifted <= 0) continue;
    const count = Math.min(5, Math.ceil(lifted / 2.5));
    for (let i = 0; i < count; i++) {
      spawn({
        x: mound.rect.x + (column + 0.5) * mound.columnWidth + (random() - 0.5) * mound.columnWidth,
        y: mound.rect.y - random() * height,
        vx: (random() - 0.5) * (140 + 420 * strength),
        vy: -(30 + random() * (200 + 260 * strength)),
        radius: 1.4 + random() * 1.8,
        stick: LIFTED_STICK_CHANCE,
        swirl,
      });
    }
    mound.heights[column] = height - lifted;
  }
}
