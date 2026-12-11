import { wheelPixels } from "@/lib/wheel-pixels";
import type { VirtuosoHandle } from "react-virtuoso";
import { findStreamItemList, USER_SCROLL_EVENTS } from "./agent-session-scroll-utils";
import { streamScrollWriterFor, type StreamScrollWriter } from "./stream-scroll-writer";
import { STREAM_TOP_GAP_PX } from "@/lib/stream-rhythm";

/**
 * Breathing room left above a prompt the navigator scrolls to: the room the
 * transcript's first row has, since the scroller now reaches the tab strip.
 */
export const JUMP_TOP_OFFSET_PX = STREAM_TOP_GAP_PX;
/** Glide only to rows within this many viewports: their neighbours are measured. */
const SMOOTH_RANGE_VIEWPORTS = 1.5;
/** Frames the scroller and list must hold still before anything is measured. */
const SETTLE_FRAMES = 3;
/** Consecutive settled checks with the prompt in place that end the jump. */
const ALIGNED_CHECKS = 4;
/** Index scrolls re-issued when the first one landed far off. */
const MAX_REISSUES = 2;
/** Hard stop for the hold loop, so a jump never polls forever. */
const MAX_JUMP_MS = 2500;
const ARRIVAL_FLASH_CLASS = "user-message-arrival-flash";

function findRow(scroller: HTMLElement, blockId: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
}

/** Distance (px) between a mounted row's top and where a jump wants it. */
function rowOffset(scroller: HTMLElement, row: HTMLElement): number {
  const delta = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  return delta - JUMP_TOP_OFFSET_PX;
}

function animationsEnabled(): boolean {
  return document.documentElement.dataset.animations !== "off";
}

const USER_BUBBLE_SELECTOR = '[data-testid="user-message-bubble"]';

function flashArrival(scroller: HTMLElement, blockId: string, selectors: readonly string[]): void {
  // With animations off the keyframes never run, so `animationend` would never
  // clear the class.
  if (!animationsEnabled()) return;
  const row = findRow(scroller, blockId);
  const target = selectors
    .map((selector) => row?.querySelector<HTMLElement>(selector))
    .find((element) => element != null);
  if (!target) return;
  target.classList.remove(ARRIVAL_FLASH_CLASS);
  // Restart the keyframes when the same target is jumped to twice in a row.
  void target.offsetWidth;
  target.classList.add(ARRIVAL_FLASH_CLASS);
  target.addEventListener("animationend", () => target.classList.remove(ARRIVAL_FLASH_CLASS), {
    once: true,
  });
}

interface JumpArgs {
  scroller: HTMLElement;
  virtuoso: VirtuosoHandle | null;
  blockId: string;
  rowIndex: number;
  /**
   * What flashes on arrival, first match inside the row: the user's bubble by
   * default (a prompt jump), a sub-agent card for the composer's agent list.
   */
  flashSelectors?: readonly string[];
  /** The jump is over: landed, given up, cancelled or taken over by the reader. */
  onSettled?: () => void;
}

function scrollToRowIndex(writer: StreamScrollWriter, { virtuoso, rowIndex }: JumpArgs): void {
  writer.scrollToIndex(virtuoso, "jump", {
    index: rowIndex,
    align: "start",
    offset: -JUMP_TOP_OFFSET_PX,
    behavior: "auto",
  });
}

/** Starts the scroll: a glide to a nearby row, an index jump otherwise. Returns whether it glides. */
function startJump(writer: StreamScrollWriter, args: JumpArgs): boolean {
  const { scroller, blockId } = args;
  const row = findRow(scroller, blockId);
  const offset = row ? rowOffset(scroller, row) : null;
  const nearby =
    offset !== null && Math.abs(offset) < scroller.clientHeight * SMOOTH_RANGE_VIEWPORTS;
  // The writer refuses a raw glide on iOS: the index scroll handles it there.
  if (
    offset !== null &&
    nearby &&
    animationsEnabled() &&
    writer.glideTo(scroller.scrollTop + offset)
  ) {
    return true;
  }
  scrollToRowIndex(writer, args);
  return false;
}

interface HoldStep {
  done: boolean;
  landed: boolean;
  /** The prompt sits in place this frame (more checks may follow). */
  aligned?: boolean;
}

/**
 * Per-frame settle loop of a jump. Nothing is measured while the scroller or
 * the list is still moving: mid-update, Virtuoso lays rows out from its
 * estimates, and "correcting" against that transient layout throws the view
 * thousands of pixels off (the list then shrinks back, clamps to the bottom,
 * and bottom-stick re-engages). Once both hold still, a small residual is
 * nudged away; a large one means the estimate was off, so the index scroll is
 * re-issued with the measurements Virtuoso now has.
 */
class JumpHold {
  private stillFrames = 0;
  private alignedChecks = 0;
  private reissues = 0;
  private lastTop: number;
  private lastHeight: number;

  constructor(
    private readonly args: JumpArgs,
    private readonly writer: StreamScrollWriter,
  ) {
    this.lastTop = args.scroller.scrollTop;
    this.lastHeight = args.scroller.scrollHeight;
  }

  /** One frame. Returns whether the jump is over and whether it landed. */
  step(): HoldStep {
    const { scroller, blockId } = this.args;
    const top = scroller.scrollTop;
    const height = scroller.scrollHeight;
    const moving = Math.abs(top - this.lastTop) >= 1 || height !== this.lastHeight;
    this.lastTop = top;
    this.lastHeight = height;
    this.stillFrames = moving ? 0 : this.stillFrames + 1;
    if (this.stillFrames < SETTLE_FRAMES) return { done: false, landed: false };

    const row = findRow(scroller, blockId);
    const residual = row ? rowOffset(scroller, row) : null;
    if (residual !== null && Math.abs(residual) <= 1) {
      this.alignedChecks += 1;
      return { done: this.alignedChecks >= ALIGNED_CHECKS, landed: true, aligned: true };
    }
    this.alignedChecks = 0;
    if (residual !== null && Math.abs(residual) < scroller.clientHeight) {
      // iOS corrects through Virtuoso's deviation offset; the writer refuses
      // the raw nudge there, and the index scroll's landing stands.
      if (!this.writer.scrollBy("jump", residual)) return { done: true, landed: true };
      // A clamped write — a prompt near the end can't reach the top — has landed.
      if (Math.abs(scroller.scrollTop - top) < 1) return { done: true, landed: true };
      this.stillFrames = 0;
      return { done: false, landed: false };
    }
    if (this.reissues < MAX_REISSUES) {
      this.reissues += 1;
      this.stillFrames = 0;
      scrollToRowIndex(this.writer, this.args);
      return { done: false, landed: false };
    }
    return { done: true, landed: row !== null };
  }
}

/**
 * Scrolls a row (a prompt, a sub-agent card) to the top of the stream and
 * flashes it on arrival.
 *
 * A nearby row glides there — everything between is already measured, so it
 * can't drift. A far row is brought in instantly by index: gliding across
 * unmeasured rows makes the target move as Virtuoso measures them, which reads
 * as a jump at the end. Either way the row is then held in place (see
 * {@link JumpHold}) while heights around it settle. Any user scroll input
 * ends the hold.
 *
 * Returns a cancel function for a newer jump or an unmount.
 */
export function jumpToRow(args: JumpArgs): () => void {
  const { scroller, blockId } = args;
  // A far jump lands through a few estimate corrections; the list stays
  // hidden until it settles, then fades in (see `data-nav-jumping` in
  // index.css) — a cut instead of a visible shuffle.
  const writer = streamScrollWriterFor(scroller);
  if (!startJump(writer, args)) scroller.dataset.navJumping = "";
  const hold = new JumpHold(args, writer);
  const deadline = performance.now() + MAX_JUMP_MS;
  let raf = 0;
  let done = false;

  const finish = (land: boolean): void => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    for (const type of USER_SCROLL_EVENTS) scroller.removeEventListener(type, abort);
    delete scroller.dataset.navJumping;
    if (land) flashArrival(scroller, blockId, args.flashSelectors ?? [USER_BUBBLE_SELECTOR]);
    args.onSettled?.();
  };
  function abort(): void {
    finish(false);
  }
  for (const type of USER_SCROLL_EVENTS) {
    scroller.addEventListener(type, abort, { passive: true });
  }

  const frame = (): void => {
    const { done: over, landed, aligned } = hold.step();
    // Reveal on the first aligned frame; the remaining checks run visibly.
    if (aligned) delete scroller.dataset.navJumping;
    if (over || performance.now() > deadline) {
      finish(over ? landed : findRow(scroller, blockId) !== null);
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return abort;
}

/**
 * Where the turn being read is probed, in px below the scroller's top edge.
 *
 * Just under a jumped-to prompt (`topProbePx`) while the transcript can still
 * scroll a whole viewport further. Over that last viewport the line slides
 * down to `bottomInsetPx` above the bottom edge: the end of a conversation
 * never reaches the top, so without the slide its last turns could never be
 * current, and a reader resting on the bottom saw the turn before theirs lit.
 */
export function focusLineOffset(
  scroller: HTMLElement,
  topProbePx: number,
  bottomInsetPx: number,
): number {
  const { scrollTop, scrollHeight, clientHeight } = scroller;
  if (clientHeight <= 0) return topProbePx;
  const remaining = Math.max(0, scrollHeight - clientHeight - scrollTop);
  if (remaining >= clientHeight) return topProbePx;
  const bottomLine = Math.max(topProbePx, clientHeight - bottomInsetPx);
  return topProbePx + (bottomLine - topProbePx) * (1 - remaining / clientHeight);
}

/**
 * Local row index of the stream row crossing each offset below the scroller's
 * top edge (null when nothing is mounted there), in one pass over the mounted
 * Virtuoso rows (a few dozen at most): cheap enough per scroll frame.
 */
export function rowsAtOffsets(
  scroller: HTMLElement,
  rowByBlockId: ReadonlyMap<string, number>,
  offsetsPx: readonly number[],
): (number | null)[] {
  const found: (number | null)[] = offsetsPx.map(() => null);
  const list = findStreamItemList(scroller);
  if (!list) return found;
  const top = scroller.getBoundingClientRect().top;
  const settled = offsetsPx.map(() => false);
  let pending = offsetsPx.length;
  for (const child of Array.from(list.children)) {
    const blockId = child.querySelector<HTMLElement>("[data-block-id]")?.dataset.blockId;
    const row = blockId === undefined ? undefined : rowByBlockId.get(blockId);
    if (row === undefined) continue;
    const bottom = child.getBoundingClientRect().bottom;
    offsetsPx.forEach((offset, i) => {
      if (settled[i]) return;
      found[i] = row;
      if (bottom > top + offset) {
        settled[i] = true;
        pending -= 1;
      }
    });
    if (pending === 0) break;
  }
  return found;
}

/** {@link rowsAtOffsets} for a single line. */
export function rowAtOffset(
  scroller: HTMLElement,
  rowByBlockId: ReadonlyMap<string, number>,
  offsetPx: number,
): number | null {
  return rowsAtOffsets(scroller, rowByBlockId, [offsetPx])[0] ?? null;
}

/**
 * Hands a wheel turned over the rail to the transcript: the rail stands beside
 * the scroller, not in it, so the wheel would otherwise scroll nothing. The
 * scroller first hears the wheel (an untrusted copy scrolls nothing), so
 * reading upward leaves the bottom as it does over the rows, then moves by the
 * same delta (one write per event: a trackpad sends many small ones). A pinch
 * (`ctrlKey`) is left to the page's zoom, and a transcript the writer may not
 * move (iOS momentum) keeps the wheel too. Returns whether it was handed over,
 * so the caller can keep it from scrolling an ancestor as well.
 */
export function forwardWheel(scroller: HTMLElement, event: WheelEvent): boolean {
  const writer = streamScrollWriterFor(scroller);
  if (event.ctrlKey || event.deltaY === 0 || !writer.canWrite("wheel")) return false;
  scroller.dispatchEvent(new WheelEvent("wheel", event));
  writer.scrollBy("wheel", wheelPixels(event.deltaY, event.deltaMode, scroller.clientHeight));
  return true;
}
