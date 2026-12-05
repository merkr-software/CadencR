import type { SnowSimulation } from "./snow-simulation";
import type { SnowFlake, SnowMound } from "./snow-types";

const TAU = Math.PI * 2;

const SNOW_FILL = "rgba(252, 253, 255, 0.95)";
const SNOW_TOP = "rgba(255, 255, 255, 0.9)";
const SNOW_SHADOW = "rgba(110, 135, 170, 0.16)";
const FLAKE_FILL = "#ffffff";
/** Columns lower than this (px) are bare: nothing is drawn over them. */
const MIN_VISIBLE_HEIGHT = 0.5;
/** How far the soft shadow under a drift hangs below the box edge (px). */
const SHADOW_DROP = 1.6;
/** Short-lived powder fades out over its last stretch of life (s). */
const POWDER_FADE_S = 0.3;

/**
 * Draw one frame of the season snow onto a 2D context already transformed to
 * CSS pixels (the host scales by devicePixelRatio via `setTransform`). Pure
 * canvas calls — the simulation state is only read, never mutated here.
 */
export function drawSnowScene(
  ctx: CanvasRenderingContext2D,
  sim: SnowSimulation,
  cssWidth: number,
  cssHeight: number,
): void {
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  for (const mound of sim.getMounds()) drawMound(ctx, mound);
  drawFlakes(ctx, sim.getFlakes());
}

/**
 * A mound is drawn as separate drifts, one per run of snow-covered columns.
 * Bare stretches of the box edge stay untouched — a single flake must never
 * paint a line along the whole box.
 */
function drawMound(ctx: CanvasRenderingContext2D, mound: SnowMound): void {
  const { heights } = mound;
  let runStart = -1;
  for (let c = 0; c <= heights.length; c++) {
    const covered = c < heights.length && heights[c] >= MIN_VISIBLE_HEIGHT;
    if (covered && runStart < 0) {
      runStart = c;
    } else if (!covered && runStart >= 0) {
      drawDrift(ctx, mound, runStart, c - 1);
      runStart = -1;
    }
  }
}

/** One snowdrift sitting on a box edge: shadow pass, body, top sheen. */
function drawDrift(
  ctx: CanvasRenderingContext2D,
  mound: SnowMound,
  from: number,
  to: number,
): void {
  ctx.beginPath();
  traceCrest(ctx, mound, from, to, SHADOW_DROP);
  ctx.closePath();
  ctx.fillStyle = SNOW_SHADOW;
  ctx.fill();

  ctx.beginPath();
  traceCrest(ctx, mound, from, to, 0);
  ctx.closePath();
  ctx.fillStyle = SNOW_FILL;
  ctx.fill();

  ctx.beginPath();
  traceCrest(ctx, mound, from, to, 0);
  ctx.strokeStyle = SNOW_TOP;
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/**
 * Trace the smoothed crest of columns `from..to`: it starts on the box edge at
 * the left foot, bends through every column top (curve endpoints at the
 * midpoints between neighbours) and lands back on the edge at the right foot,
 * so the drift tapers to nothing at both ends.
 */
function traceCrest(
  ctx: CanvasRenderingContext2D,
  mound: SnowMound,
  from: number,
  to: number,
  dy: number,
): void {
  const { rect, heights, columnWidth } = mound;
  const edgeY = rect.y + dy;
  const leftFoot = rect.x + from * columnWidth;
  const rightFoot = rect.x + (to + 1) * columnWidth;
  ctx.moveTo(leftFoot, edgeY);
  for (let c = from; c <= to; c++) {
    const x = rect.x + (c + 0.5) * columnWidth;
    const y = edgeY - heights[c];
    const nextX = c < to ? rect.x + (c + 1.5) * columnWidth : rightFoot;
    const nextY = c < to ? edgeY - heights[c + 1] : edgeY;
    ctx.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
  }
  ctx.lineTo(rightFoot, edgeY);
}

function drawFlakes(ctx: CanvasRenderingContext2D, flakes: readonly SnowFlake[]): void {
  ctx.fillStyle = FLAKE_FILL;
  for (const flake of flakes) {
    ctx.globalAlpha = flake.alpha * Math.min(1, flake.life / POWDER_FADE_S);
    ctx.beginPath();
    if (flake.kind === "clump") traceClump(ctx, flake);
    else ctx.arc(flake.x, flake.y, flake.radius, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** A clump reads as a lumpy snowball: one big blob with two smaller ones fused on. */
function traceClump(ctx: CanvasRenderingContext2D, clump: SnowFlake): void {
  const { x, y, radius } = clump;
  addBlob(ctx, x, y, radius * 0.85);
  addBlob(ctx, x - radius * 0.55, y + radius * 0.3, radius * 0.55);
  addBlob(ctx, x + radius * 0.5, y - radius * 0.25, radius * 0.5);
}

function addBlob(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.moveTo(x + radius, y);
  ctx.arc(x, y, radius, 0, TAU);
}
