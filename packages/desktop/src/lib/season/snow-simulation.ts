/**
 * Pure snowfall simulation behind the holiday "season mode" overlay.
 *
 * The simulation is DOM-free so it can be unit-tested: the host component feeds
 * it viewport-sized surface rectangles (`setSurfaces`, collected from
 * `[data-season-surface]` elements) and steps it with `step(dt)`.
 *
 * Model:
 * - Flakes fall with a per-flake terminal velocity plus a sinusoidal sway.
 * - A flake reaching a surface sticks with some probability (otherwise it sails
 *   on, so the sky stays populated below wide boxes); its mass joins that
 *   surface's mound, rolling a few columns sideways to find room.
 * - Mounds are self-limiting. Snow beyond a column's ceiling, or a pile loaded
 *   past its comfortable thickness, gives way: a packet breaks off the crest
 *   and falls in front of the box (a "clump", accelerating like a lump of snow
 *   does). It lands on the box below, feeding that pile — which may in turn
 *   give way — and bursts into a short puff of powder. Drifts therefore tumble
 *   from floor to floor until they leave the viewport.
 * - `shake()` is the snow-globe easter egg (moving the window): every mound is
 *   lifted into airborne flakes with random velocities, and the flakes already
 *   in the air are thrown too. Gravity is damped and drag raised while a flake
 *   swirls, then it slows down and settles back onto the surfaces.
 * - `shakeZone()` is the same burst confined to one viewport rectangle, which is
 *   what a hard scroll uses: only the snow of the scroller that moved takes off.
 * - `nudge()` shifts the loose flakes against a window displacement so they
 *   lag behind the moving window.
 */

import {
  clampShakeStrength,
  liftDrift,
  shakeSwirlSeconds,
  throwLooseFlakes,
  zoneHoldsMound,
} from "./snow-shake";
import {
  FLOOR_ID,
  SNOW_PER_RADIUS,
  addSnow,
  clumpMass,
  clumpRadius,
  columnCount,
  columnIndexOf,
  createMound,
  fitColumns,
  loadExcess,
  maxHeightFor,
  meltMound,
  relaxMound,
  takeSnow,
} from "./snow-mounds";
import { CALM_INTENSITY } from "./season-intensity";
import type {
  SeasonIntensityProfile,
  SeasonSurfaceRect,
  SeasonZoneRect,
  SnowFlake,
  SnowFlakeSeed,
  SnowMound,
  SnowSimulationOptions,
} from "./snow-types";

const MAX_DT_SECONDS = 0.05;
/**
 * Hard ceiling on how many particles exist at once, whatever the intensity
 * asks for. The blizzard targets more flakes than any window needs, and every
 * one of them costs an arc and a fill per frame, so the sky stops here.
 */
export const MAX_SNOW_FLAKES = 1200;
const HARD_FLAKE_CAP = MAX_SNOW_FLAKES;
/**
 * Chance a flake from the sky sticks when it first touches a surface. Below 1
 * on purpose: the rest sails on, so snow keeps falling past wide boxes instead
 * of dying on the first one, and every box further down gets its share.
 */
const SKY_STICK_CHANCE = 0.25;
/**
 * Snow melting off every drift (px/s). Keeps the piles to a light dusting that
 * comes and goes: a box never ends up buried, however long the mode stays on.
 */
const MELT_PER_SECOND = 0.05;
/** Radius range (px) of a clump when it breaks off a drift. */
const CLUMP_MIN_RADIUS = 3.4;
const CLUMP_MAX_RADIUS = 6;
/** Lighter than this (height × columns) isn't worth sending down as a clump. */
const MIN_CLUMP_MASS = 4;
/** A lump of snow falls much faster than a flake (terminal speed, px/s). */
const CLUMP_MIN_FALL_SPEED = 380;
const CLUMP_FALL_SPEED_RANGE = 200;
/** Share of a clump's mass that stays on the pile it hits; the rest becomes powder. */
const IMPACT_KEEP = 0.7;
/** A landing's overflow lighter than this is simply lost. */
const MIN_OVERFLOW = 0.4;
/** Random columns tested for overload on each relax tick. */
const AVALANCHE_SAMPLES = 3;
const AVALANCHE_BASE_CHANCE = 0.02;
const AVALANCHE_EXCESS_GAIN = 0.4;
/** Chance per relax tick that a surface that lost focus sheds another packet. */
const DRAIN_CHANCE = 0.6;
/** Columns with less snow than this (px) are no longer worth a packet. */
const DRAIN_MIN_HEIGHT = 0.4;
/** How a landing clump's mass spreads over the columns around the impact. */
const IMPACT_SPREAD = [0.12, 0.23, 0.3, 0.23, 0.12];
const IMPACT_CENTER = Math.floor(IMPACT_SPREAD.length / 2);
/** Fraction of a window displacement that loose flakes lag behind by. */
const NUDGE_FOLLOW = 0.6;

export class SnowSimulation {
  private width: number;
  private height: number;
  private readonly columnWidth: number;
  private readonly maxMoundHeight: number;
  private readonly maxSlope: number;
  private readonly meltPerSecond: number;
  private readonly random: () => number;
  private intensity: SeasonIntensityProfile = CALM_INTENSITY;
  /** Drift ceiling once the intensity multiplier is applied. */
  private moundCeiling: number;
  private flakes: SnowFlake[] = [];
  private readonly mounds = new Map<string, SnowMound>();
  private shakeTime = 0;
  private spawnCredit = 0;
  private tick = 0;
  /** Simulated seconds since mounds were last relaxed. */
  private sinceRelax = 0;
  /** Simulated seconds elapsed. */
  private time = 0;
  /** Scrollers (by group id) whose surfaces take no new snow until that time. */
  private readonly quietUntil = new Map<string, number>();

  constructor(options: SnowSimulationOptions) {
    this.width = options.width;
    this.height = options.height;
    this.columnWidth = options.columnWidth ?? 6;
    this.maxMoundHeight = options.maxMoundHeight ?? 3;
    this.moundCeiling = this.maxMoundHeight;
    this.maxSlope = options.maxSlope ?? 4;
    this.meltPerSecond = options.meltPerSecond ?? MELT_PER_SECOND;
    this.random = options.random ?? Math.random;
    this.mounds.set(FLOOR_ID, createMound(this.floorRect(), this.columnWidth, this.moundCeiling));
  }

  /**
   * Retune a running storm. The overlay reads the reglette every frame, so a
   * drag lands here without stopping the loop: the flakes already in the air
   * just start falling and drifting at the new rate, and every drift gets the
   * new ceiling.
   */
  setIntensity(profile: SeasonIntensityProfile): void {
    this.intensity = profile;
    const ceiling = this.maxMoundHeight * profile.moundHeight;
    if (ceiling === this.moundCeiling) return;
    this.moundCeiling = ceiling;
    for (const mound of this.mounds.values()) {
      mound.maxHeight = maxHeightFor(mound.rect, ceiling);
    }
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const floor = this.mounds.get(FLOOR_ID);
    if (floor) this.moveMound(floor, this.floorRect());
  }

  /**
   * Replace the tracked surfaces. Mounds are keyed by surface id, so snow
   * already piled on a still-present surface survives rescans (scrolling,
   * layout shifts); surfaces that disappeared shed their mound.
   */
  setSurfaces(rects: SeasonSurfaceRect[]): void {
    this.updateSurfaces(rects);
    const keep = new Set<string>([FLOOR_ID, ...rects.map((rect) => rect.id)]);
    for (const id of [...this.mounds.keys()]) {
      if (!keep.has(id)) this.mounds.delete(id);
    }
  }

  /**
   * Replace the surfaces of one scroller: the ones it still shows are moved, the
   * ones that scrolled out of its viewport lose their drift, and every other
   * scroller keeps the mounds it had. This is what a moving scroller does every
   * frame, without a document-wide scan.
   */
  setScrollerSurfaces(group: string, rects: SeasonSurfaceRect[]): void {
    this.updateSurfaces(rects);
    const keep = new Set(rects.map((rect) => rect.id));
    for (const [id, mound] of [...this.mounds]) {
      if (mound.rect.group === group && !keep.has(id)) this.mounds.delete(id);
    }
  }

  /**
   * Move the given surfaces, and only them: a scroller that is scrolling
   * re-measures its own boxes every frame without a document-wide scan, and its
   * neighbours keep the mounds they had.
   */
  updateSurfaces(rects: SeasonSurfaceRect[]): void {
    for (const rect of rects) {
      const existing = this.mounds.get(rect.id);
      if (existing) this.moveMound(existing, rect);
      else if (!rect.inert) {
        this.mounds.set(rect.id, createMound(rect, this.columnWidth, this.moundCeiling));
      }
    }
  }

  step(rawDt: number): void {
    const dt = Math.min(MAX_DT_SECONDS, Math.max(0, rawDt));
    if (dt <= 0) return;
    this.tick += 1;
    this.time += dt;
    if (this.shakeTime > 0) this.shakeTime = Math.max(0, this.shakeTime - dt);
    this.spawn(dt);
    this.integrate(dt);
    this.sinceRelax += dt;
    // Relax at ~20 Hz even on 60+ Hz displays: mound creep reads calmer.
    if (this.tick % 3 === 0) {
      this.relaxMounds(this.sinceRelax * this.meltPerSecond);
      this.sinceRelax = 0;
    }
  }

  /**
   * Snow-globe burst over the whole window: every drift takes off, the loose
   * flakes caught in it swirl, then everything settles. `strength` is clamped to
   * [0.15, 1]. Dragging the window is what this is for.
   */
  shake(strength: number): void {
    this.shakeZone(null, strength);
  }

  /**
   * The same burst, confined to `zone` when one is given: only the drifts whose
   * box edge sits inside that viewport and the flakes already falling through it
   * are thrown. One pane scrolling must not empty the snow of its neighbours.
   */
  shakeZone(zone: SeasonZoneRect | null, strength: number): void {
    const s = clampShakeStrength(strength);
    const swirl = shakeSwirlSeconds(s);
    // Only a window-wide shake refills the sky faster. A scroller thrown hard
    // must not spawn extra flakes over the panes it does not own.
    if (zone == null) this.shakeTime = Math.max(this.shakeTime, swirl);
    throwLooseFlakes(this.flakes, zone, swirl, s, this.random);
    for (const mound of this.mounds.values()) {
      if (zone != null && !zoneHoldsMound(zone, mound.rect)) continue;
      this.liftMound(mound, s, 1, swirl);
    }
  }

  /**
   * A scroller was moved hard: shake `share` (0–1) of the snow off every surface
   * in it, and keep them shut to new snow while the scrolling goes on (until
   * `quietSeconds` after the last call), so snow doesn't pile up again on
   * content that is still moving. Only the first call of a burst lifts snow.
   */
  disturbGroup(group: string, strength: number, share: number, quietSeconds: number): void {
    for (const [id, until] of this.quietUntil) {
      if (until <= this.time) this.quietUntil.delete(id);
    }
    const alreadyShaken = this.quietUntil.has(group);
    this.quietUntil.set(group, this.time + quietSeconds);
    if (alreadyShaken) return;
    const s = clampShakeStrength(strength);
    for (const mound of this.mounds.values()) {
      if (mound.rect.group === group) this.liftMound(mound, s, Math.min(1, Math.max(0, share)));
    }
  }

  /**
   * The window moved by (dx, dy) px: loose flakes stay put in the air, so they
   * shift against the displacement and pick up some turbulence.
   */
  nudge(dx: number, dy: number): void {
    const turbulence = Math.hypot(dx, dy) * 5;
    for (const flake of this.flakes) {
      flake.x -= dx * NUDGE_FOLLOW;
      flake.y -= dy * NUDGE_FOLLOW;
      flake.vx += (this.random() - 0.5) * turbulence;
      flake.vy += (this.random() - 0.5) * turbulence;
    }
  }

  getFlakes(): readonly SnowFlake[] {
    return this.flakes;
  }

  getMounds(): SnowMound[] {
    return [...this.mounds.values()];
  }

  get isShaking(): boolean {
    return this.shakeTime > 0;
  }

  private floorRect(): SeasonSurfaceRect {
    return { id: FLOOR_ID, x: 0, y: this.height, width: this.width };
  }

  private moveMound(mound: SnowMound, rect: SeasonSurfaceRect): void {
    mound.rect = rect;
    mound.maxHeight = maxHeightFor(rect, this.moundCeiling);
    mound.heights = fitColumns(mound.heights, columnCount(rect.width, this.columnWidth));
  }

  private targetFlakeCount(): number {
    const byArea = Math.round((this.width * this.height) / 70000);
    const calm = Math.max(14, Math.min(45, byArea));
    // A flurry still needs a few flakes to read as snow, however small the window.
    return Math.max(3, Math.round(calm * this.intensity.density));
  }

  private spawn(dt: number): void {
    const target = this.targetFlakeCount();
    const rate = (target / 6) * (this.shakeTime > 0 ? 3 : 1);
    this.spawnCredit += rate * dt;
    while (this.spawnCredit >= 1 && this.flakes.length < target) {
      this.spawnCredit -= 1;
      this.spawnFlake({
        x: this.random() * this.width,
        y: -8,
        vx: (this.random() - 0.5) * 20,
        vy: 0,
        radius: 1.2 + this.random() * 2,
      });
    }
    if (this.flakes.length >= target) this.spawnCredit = Math.min(this.spawnCredit, 1);
  }

  private spawnFlake(seed: SnowFlakeSeed): void {
    if (this.flakes.length >= HARD_FLAKE_CAP) return;
    this.flakes.push({
      kind: seed.kind ?? "flake",
      x: seed.x,
      y: seed.y,
      vx: seed.vx,
      vy: seed.vy,
      radius: seed.radius,
      fallSpeed: seed.fallSpeed ?? 45 + this.random() * 85,
      swayPhase: this.random() * Math.PI * 2,
      swaySpeed: 1.2 + this.random() * 2.4,
      swayAmp: seed.swayAmp ?? 8 + this.random() * 22,
      alpha: seed.alpha ?? 0.55 + this.random() * 0.45,
      stick: seed.stick ?? SKY_STICK_CHANCE,
      passedY: seed.passedY ?? Number.NEGATIVE_INFINITY,
      life: seed.life ?? Number.POSITIVE_INFINITY,
      swirl: seed.swirl ?? 0,
    });
  }

  private integrate(dt: number): void {
    const survivors: SnowFlake[] = [];
    for (const flake of this.flakes) {
      flake.life -= dt;
      if (flake.life <= 0) continue;
      if (flake.swirl > 0) flake.swirl = Math.max(0, flake.swirl - dt);
      const shaking = flake.swirl > 0;
      flake.swayPhase += flake.swaySpeed * dt;
      // The sky flakes carry their base speed and swing, scaled by the live
      // profile here, so moving the reglette retunes the ones already falling.
      // Clumps and powder keep the speed they were thrown with.
      const scaled = flake.kind === "flake";
      const fallSpeed = scaled ? flake.fallSpeed * this.intensity.fallSpeed : flake.fallSpeed;
      const swayAmp = scaled ? flake.swayAmp * this.intensity.sway : flake.swayAmp;
      const targetVy = fallSpeed * (shaking ? 0.3 : 1);
      flake.vy += (targetVy - flake.vy) * Math.min(1, 4 * dt);
      if (shaking) {
        flake.vx += (this.random() - 0.5) * 900 * dt;
        flake.vy += (this.random() - 0.5) * 650 * dt;
      }
      // Drag is what makes a shaken flake visibly "slow down" before settling.
      const drag = Math.min(1, (shaking ? 1.1 : 2.4) * dt);
      flake.vx *= 1 - drag;
      // Wind only pushes the flakes of the sky: a clump breaking off a drift
      // falls straight down, and powder keeps the puff it was born with.
      const wind = flake.kind === "flake" ? this.intensity.wind : 0;
      flake.x += (flake.vx + wind + Math.sin(flake.swayPhase) * swayAmp) * dt;
      const fromY = flake.y;
      flake.y += flake.vy * dt;
      if (flake.x < -12) flake.x = this.width + 10;
      else if (flake.x > this.width + 12) flake.x = -10;
      if (this.land(flake, fromY)) continue;
      if (flake.y > this.height + 24) continue;
      survivors.push(flake);
    }
    this.flakes = survivors;
  }

  /**
   * Land the flake on the highest surface it has reached, if any — unless it
   * fails the stick roll, in which case it sails past that surface for good.
   *
   * `fromY` is where the flake was before this step: a long frame can move it
   * past a box's top without ever overlapping it, so the contact test spans the
   * whole step instead of the final position.
   */
  private land(flake: SnowFlake, fromY: number): boolean {
    if (flake.kind === "powder") return false;
    let best: SnowMound | null = null;
    let bestCol = 0;
    let bestTop = Number.POSITIVE_INFINITY;
    for (const mound of this.mounds.values()) {
      const { rect } = mound;
      if (this.isShut(rect) || rect.y <= flake.passedY) continue;
      if (flake.x < rect.x - flake.radius || flake.x > rect.x + rect.width + flake.radius) {
        continue;
      }
      const col = columnIndexOf(mound, flake.x);
      const top = rect.y - mound.heights[col];
      if (top < fromY - flake.radius) continue;
      if (top < bestTop) {
        best = mound;
        bestTop = top;
        bestCol = col;
      }
    }
    if (best == null || flake.y + flake.radius < bestTop) return false;
    if (this.random() >= flake.stick) {
      flake.passedY = best.rect.y;
      return false;
    }
    if (flake.kind === "clump") this.landClump(best, bestCol, flake);
    else this.deposit(best, bestCol, flake.radius * SNOW_PER_RADIUS);
    return true;
  }

  /** An inert surface, or one in a scroller that is being moved, takes no new snow. */
  private isShut(rect: SeasonSurfaceRect): boolean {
    if (rect.inert) return true;
    return rect.group !== undefined && this.time < (this.quietUntil.get(rect.group) ?? 0);
  }

  /** Add snow to a drift; whatever doesn't fit makes the pile give way. */
  private deposit(mound: SnowMound, col: number, mass: number): void {
    const overflow = addSnow(mound, col, mass);
    if (overflow > MIN_OVERFLOW && mound.rect.id !== FLOOR_ID) {
      this.avalanche(mound, col, overflow);
    }
  }

  /**
   * A clump hits a drift: its mass spreads over the columns around the impact
   * (what doesn't fit sets off the next avalanche) and it bursts into powder.
   */
  private landClump(mound: SnowMound, col: number, clump: SnowFlake): void {
    const mass = clumpMass(clump.radius, mound.columnWidth) * IMPACT_KEEP;
    let overflow = 0;
    IMPACT_SPREAD.forEach((share, i) => {
      const c = col + i - IMPACT_CENTER;
      const part = mass * share;
      overflow += c < 0 || c >= mound.heights.length ? part : addSnow(mound, c, part);
    });
    if (overflow > MIN_OVERFLOW && mound.rect.id !== FLOOR_ID) {
      this.avalanche(mound, col, overflow);
    }
    this.puff(clump.x, mound.rect.y - mound.heights[col], clump.radius);
  }

  private relaxMounds(melt: number): void {
    for (const mound of this.mounds.values()) {
      if (mound.rect.inert) {
        this.drain(mound);
        continue;
      }
      meltMound(mound, melt);
      relaxMound(mound, this.maxSlope);
      if (mound.rect.id !== FLOOR_ID) this.maybeAvalanche(mound);
    }
  }

  /**
   * A surface that stopped holding snow (its conversation lost focus) lets its
   * pile slide off in packets onto whatever lies below, then goes away. A
   * packet too light to form still takes the thin remnant with it, so the pile
   * always empties.
   */
  private drain(mound: SnowMound): void {
    const count = mound.heights.length;
    const start = Math.floor(this.random() * count);
    let col = -1;
    for (let i = 0; i < count && col < 0; i++) {
      const candidate = (start + i) % count;
      if (mound.heights[candidate] > DRAIN_MIN_HEIGHT) col = candidate;
    }
    if (col < 0) this.mounds.delete(mound.rect.id);
    else if (this.random() < DRAIN_CHANCE) this.avalanche(mound, col);
  }

  /** A pile loaded past its comfortable thickness may shed a packet. */
  private maybeAvalanche(mound: SnowMound): void {
    for (let i = 0; i < AVALANCHE_SAMPLES; i++) {
      const col = Math.floor(this.random() * mound.heights.length);
      const excess = loadExcess(mound, col);
      if (excess <= 0) continue;
      if (this.random() < AVALANCHE_BASE_CHANCE + AVALANCHE_EXCESS_GAIN * excess) {
        this.avalanche(mound, col);
      }
    }
  }

  /**
   * Break a packet off the crest at `col` (plus any `incoming` overflow) and
   * let it fall in front of the box. It ignores its own surface and always
   * sticks to the next one down, so the drift visibly moves a floor lower.
   */
  private avalanche(mound: SnowMound, col: number, incoming = 0): void {
    const wanted = CLUMP_MIN_RADIUS + this.random() * (CLUMP_MAX_RADIUS - CLUMP_MIN_RADIUS);
    const crest = mound.rect.y - mound.heights[col];
    const scooped = takeSnow(
      mound,
      col,
      Math.max(0, clumpMass(wanted, mound.columnWidth) - incoming),
    );
    const mass = scooped + incoming;
    if (mass < MIN_CLUMP_MASS) return;
    const radius = clumpRadius(mass, mound.columnWidth);
    this.spawnFlake({
      kind: "clump",
      x: mound.rect.x + (col + 0.5) * mound.columnWidth,
      y: crest + radius * 0.25,
      vx: (this.random() - 0.5) * 24,
      vy: 4,
      radius,
      swayAmp: 0,
      stick: 1,
      alpha: 0.96,
      fallSpeed: CLUMP_MIN_FALL_SPEED + this.random() * CLUMP_FALL_SPEED_RANGE,
      passedY: mound.rect.y,
    });
  }

  /** The burst of fine snow a clump throws up when it hits. */
  private puff(x: number, y: number, radius: number): void {
    const count = 3 + Math.floor(this.random() * 4) + (radius > 3.5 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      this.spawnFlake({
        kind: "powder",
        x: x + (this.random() - 0.5) * radius * 2,
        y,
        vx: (this.random() - 0.5) * 120,
        vy: -(25 + this.random() * 90),
        radius: 0.7 + this.random() * 0.8,
        swayAmp: 3,
        stick: 0,
        life: 0.45 + this.random() * 0.5,
      });
    }
  }

  private liftMound(mound: SnowMound, strength: number, share = 1, swirl = 0): void {
    liftDrift(mound, strength, share, swirl, (seed) => this.spawnFlake(seed), this.random);
  }
}
