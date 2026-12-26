import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { KeyedRow, RowHeights } from "./row-range";

/**
 * Angular frequency (1/s) of the critically damped spring that carries the
 * glide. A one-line kick from rest settles to 5% in ~220ms (ωt ≈ 4.74), the
 * duration of the app's `fade-up`.
 */
const GLIDE_OMEGA = 22;
/** Below this the glide is done: the rest is a sub-pixel the eye can't see. */
const SETTLED_PX = 0.5;
/** A frame longer than this (a long task, a hidden window) settles at once. */
const MAX_FRAME_S = 0.1;
/**
 * Growth past this share of the viewport is not streaming: a conversation
 * opening, a tall block landing in one commit. Gliding a whole screen would
 * read as a slow scroll the reader never asked for, so it snaps as before.
 */
const MAX_GLIDE_VIEWPORT_SHARE = 0.5;

/**
 * Whether the list is on screen. In a hidden pooled workspace it is laid out
 * but unpainted (`visibility: hidden`): a glide started there would still be
 * under way, the rows held down, when the workspace shows.
 */
function isPainted(list: HTMLElement): boolean {
  // Visibility inherits: the list's own computed value tells.
  return getComputedStyle(list).visibility !== "hidden";
}

/** How many of the last rows a chunk may change; the row before them measures their growth. */
const TAIL_ROWS = 2;

/**
 * The visible motion of a reply streaming in while the view follows the end:
 * the rows glide up to their new place instead of jumping there.
 *
 * The scroll itself is untouched: the view is anchored to the transcript's
 * end, so the rows are already in place in the frame the content grows, and
 * every layout read sees the settled geometry. The glide is purely visual: the
 * rows are translated back down by what the tail grew, then a spring brings the
 * translation to zero. The footer (the working cursor and its timer) is not
 * translated, so it does not move at all. With `overflow-y: clip` on the list,
 * the newest line rises out from the footer's top edge instead of being drawn
 * over the timer.
 *
 * A conversation shorter than the view hangs from its top instead: its rows
 * stay put while the free room under them fills up, and there is nothing to
 * glide until it is gone.
 *
 * Runs only while the view follows the end; `release` hands the remaining
 * offset to the scroll position when it stops.
 */
export class TailGlide {
  private offset = 0;
  private velocity = 0;
  private frame = 0;
  private lastTime = 0;

  /** The row before the tail, and its distance from the end when last seen. */
  private reference: { key: string; distance: number } | null = null;
  /** Free room under the transcript when last seen. */
  private room = 0;

  constructor(
    private readonly scroller: HTMLElement,
    private readonly list: HTMLElement,
  ) {}

  /** Rows were measured: glides over what the tail grew by, when it is `live` output. */
  follow<Row extends KeyedRow>(
    rows: readonly Row[],
    heights: RowHeights<Row>,
    live: boolean,
  ): void {
    const { reference } = this;
    const from = reference ? rows.findLastIndex((row) => row.key === reference.key) : -1;
    const grown = reference && from >= 0 ? heights.below(rows, from) - reference.distance : 0;
    const next = rows.length - 1 - TAIL_ROWS;
    this.reference =
      next >= 0 ? { key: rows[next].key, distance: heights.below(rows, next) } : null;
    const room = this.freeRoom();
    const filled = Math.max(0, this.room - room);
    this.room = room;
    if (animationsDisabled()) this.stop();
    else if (live && grown > filled) this.absorb(grown - filled);
  }

  /** What is left of the view under a transcript that does not fill it. */
  private freeRoom(): number {
    const content = this.list.parentElement;
    if (!content) return 0;
    const bottom = content.getBoundingClientRect().bottom;
    return Math.max(0, this.scroller.getBoundingClientRect().bottom - bottom);
  }

  /**
   * The tail just grew by `delta` px: show it as a glide. Returns false when
   * that is too much to glide (it then snaps).
   */
  absorb(delta: number): boolean {
    const viewport = this.scroller.clientHeight;
    if (delta <= 0 || delta > viewport * MAX_GLIDE_VIEWPORT_SHARE || !isPainted(this.list)) {
      this.stop();
      return false;
    }
    // A kick displaces the spring without touching its velocity, so a glide
    // already under way carries on smoothly instead of restarting.
    this.offset = Math.min(this.offset + delta, viewport);
    this.apply();
    if (!this.frame) {
      this.lastTime = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
    return true;
  }

  /**
   * Ends the glide where it stands and returns the offset still in flight, so
   * the caller can move the scroll position by it and nothing jumps on screen.
   */
  release(): number {
    const rest = this.offset;
    this.stop();
    return rest;
  }

  /** Drops the glide at once. */
  stop(): void {
    if (!this.frame && this.offset === 0) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.offset = 0;
    this.velocity = 0;
    this.apply();
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    const dt = Math.min(Math.max(0, (now - this.lastTime) / 1000), MAX_FRAME_S);
    this.lastTime = now;
    this.step(dt);
    if (this.offset <= SETTLED_PX || dt >= MAX_FRAME_S) {
      this.stop();
      return;
    }
    this.apply();
    this.frame = requestAnimationFrame(this.tick);
  };

  /** Closed-form critically damped spring: exact for any frame length. */
  private step(dt: number): void {
    const decay = Math.exp(-GLIDE_OMEGA * dt);
    const drive = this.velocity + GLIDE_OMEGA * this.offset;
    this.offset = (this.offset + drive * dt) * decay;
    this.velocity = (this.velocity - GLIDE_OMEGA * drive * dt) * decay;
    // Critically damped from a kick it never crosses zero, but a large
    // velocity left over from a previous kick could: never glide past rest.
    if (this.offset < 0) {
      this.offset = 0;
      this.velocity = 0;
    }
  }

  private apply(): void {
    // Every frame, not once: a row mounted mid-glide must ride with the others.
    const transform = this.offset > 0 ? `translateY(${this.offset}px)` : "";
    for (const row of this.list.children) {
      if (row instanceof HTMLElement) row.style.transform = transform;
    }
    this.list.style.overflowY = this.offset > 0 ? "clip" : "";
  }
}
