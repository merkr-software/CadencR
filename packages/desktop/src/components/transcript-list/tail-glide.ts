import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { AT_REST, glideKeyframes, snapToPixel, springAt, type Spring } from "./glide-spring";
import type { KeyedRow, RowHeights } from "./row-range";
import type { TranscriptDom } from "./view-hold";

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

/** The time of the frame being made, on the clock animations run on. */
function timelineNow(): number {
  const { currentTime } = document.timeline;
  // Null in a document without a window, where nothing plays.
  return typeof currentTime === "number" ? currentTime : 0;
}

/** How many of the last rows a chunk may change; the row before them measures their growth. */
const TAIL_ROWS = 2;

/**
 * The visible motion of a reply streaming in while the view follows the end:
 * the rows glide up to their new place instead of jumping there.
 *
 * The scroll itself is untouched: the view is anchored to the transcript's
 * end, so the rows are already in place in the frame the content grows, and
 * every layout size read sees the settled geometry. The glide is purely visual:
 * the rows' box is translated back down by what the tail grew, then a spring
 * brings the translation to zero. The footer (the working cursor and its
 * timer) is outside that box, so it does not move at all. With
 * `overflow-y: clip` on the box around the rows', the newest line rises out
 * from the footer's top edge instead of being drawn over the timer.
 *
 * The spring is known in advance, so it is handed whole to the compositor as
 * one animation, replaced by the next growth's from where it stands. No frame
 * loop may move the rows: the main thread would restyle, paint and layer them on
 * every frame of a reply. It also goes on through a long task, on time.
 *
 * A conversation shorter than the view hangs from its top instead: its rows
 * stay put while the free room under them fills up, and there is nothing to
 * glide until it is gone.
 *
 * Runs only while the view follows the end; `release` hands the remaining
 * offset to the scroll position when it stops.
 */
export class TailGlide {
  private animation: Animation | null = null;
  /** Takes the animation away once the rows are in their place. */
  private settling: ReturnType<typeof setTimeout> | undefined;
  /** The spring as the animation started, at `startedAt` on the document's timeline. */
  private spring: Spring = AT_REST;
  private startedAt = 0;

  /** The row before the tail, and its distance from the end when last seen. */
  private reference: { key: string; distance: number } | null = null;
  /** Free room under the transcript when last seen. */
  private room = 0;

  constructor(private readonly dom: TranscriptDom) {}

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
    const { scroller, content } = this.dom;
    const { bottom } = content.getBoundingClientRect();
    return Math.max(0, scroller.getBoundingClientRect().bottom - bottom);
  }

  /**
   * The tail just grew by `delta` px: show it as a glide. Returns false when
   * that is too much to glide (it then snaps).
   */
  absorb(delta: number): boolean {
    const { scroller, list, rowsClip } = this.dom;
    const viewport = scroller.clientHeight;
    if (delta <= 0 || delta > viewport * MAX_GLIDE_VIEWPORT_SHARE || !isPainted(list)) {
      this.stop();
      return false;
    }
    // Not the frame's time, on the same clock: the frame may be long under way (a
    // heavy row to mount). A new glide would show with its start already past, and
    // the one under way has moved on since.
    const now = performance.now();
    // A kick displaces the spring without touching its velocity, so a glide
    // already under way carries on smoothly instead of restarting.
    const { offset, velocity } = this.springNow(now);
    this.spring = { offset: Math.min(offset + delta, viewport), velocity };
    this.startedAt = now;
    const { keyframes, duration, settledAt } = glideKeyframes(this.spring, devicePixelRatio);
    // Backwards: this frame's time may come before the start.
    const animation = list.animate(keyframes, { duration, fill: "backwards" });
    // Not left to the browser, which would count from the frame it is first
    // shown in, a pause in the glide it carries on from.
    animation.startTime = now;
    this.animation?.cancel();
    this.animation = animation;
    clearTimeout(this.settling);
    this.settling = setTimeout(() => this.stop(), settledAt);
    rowsClip.style.overflowY = "clip";
    return true;
  }

  /**
   * Ends the glide where it stands and returns the offset still in flight, so
   * the caller can move the scroll position by it and nothing jumps on screen.
   */
  release(): number {
    const { offset } = this.springNow(timelineNow());
    this.stop();
    return snapToPixel(offset, devicePixelRatio);
  }

  /** Drops the glide at once. */
  stop(): void {
    clearTimeout(this.settling);
    if (!this.animation) return;
    this.animation.cancel();
    this.animation = null;
    this.dom.rowsClip.style.overflowY = "";
  }

  private springNow(now: number): Spring {
    return this.animation ? springAt(this.spring, now - this.startedAt) : AT_REST;
  }
}
