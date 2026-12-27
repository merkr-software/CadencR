import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { wheelPixels } from "@/lib/wheel-pixels";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { ROW_KEY_ATTRIBUTE } from "@/components/transcript-list/view-anchor";
import { STREAM_TOP_GAP_PX } from "@/lib/stream-rhythm";

/**
 * Breathing room left above a prompt the navigator scrolls to: the room the
 * transcript's first row has, since the scroller now reaches the tab strip.
 */
export const JUMP_TOP_OFFSET_PX = STREAM_TOP_GAP_PX;
const ARRIVAL_FLASH_CLASS = "user-message-arrival-flash";

const USER_BUBBLE_SELECTOR = '[data-testid="user-message-bubble"]';

function flashArrival(row: Element, selectors: readonly string[]): void {
  // With animations off the keyframes never run, so `animationend` would never
  // clear the class.
  if (animationsDisabled()) return;
  const target = selectors
    .map((selector) => row.querySelector<HTMLElement>(selector))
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
  transcript: TranscriptScroll;
  /** Key of the row to bring to the top. */
  rowKey: string;
  /**
   * What flashes on arrival, first match inside the row: the user's bubble by
   * default (a prompt jump), a sub-agent card for the composer's agent list.
   */
  flashSelectors?: readonly string[];
}

/**
 * Brings a row (a prompt, a sub-agent card) to the top of the transcript and
 * flashes it on arrival. A nearby row glides there; a far one is a cut, and the
 * rows fade in around it (`data-nav-jumping`, transcript-list.css). Returns
 * whether there is such a row.
 */
export function jumpToRow({ transcript, rowKey, flashSelectors }: JumpArgs): boolean {
  const { scroller } = transcript;
  if (!scroller) return false;
  const way = transcript.showRow({
    key: rowKey,
    at: JUMP_TOP_OFFSET_PX,
    smooth: !animationsDisabled(),
    onArrive: (row) => flashArrival(row, flashSelectors ?? [USER_BUBBLE_SELECTOR]),
  });
  if (way === "cut" && !animationsDisabled()) {
    scroller.dataset.navJumping = "";
    requestAnimationFrame(() => delete scroller.dataset.navJumping);
  }
  return way !== null;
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
  const { scrollTop, clientHeight } = scroller;
  if (clientHeight <= 0) return topProbePx;
  // The offset counts from the transcript's end, 0 there and negative above.
  const remaining = Math.max(0, -scrollTop);
  if (remaining >= clientHeight) return topProbePx;
  const bottomLine = Math.max(topProbePx, clientHeight - bottomInsetPx);
  return topProbePx + (bottomLine - topProbePx) * (1 - remaining / clientHeight);
}

/**
 * Local row index of the stream row crossing each offset below the scroller's
 * top edge (null when nothing is mounted there), in one pass over the mounted
 * rows (a few dozen at most): cheap enough per scroll frame.
 */
export function rowsAtOffsets(
  scroller: HTMLElement,
  rowByKey: ReadonlyMap<string, number>,
  offsetsPx: readonly number[],
): (number | null)[] {
  const found: (number | null)[] = offsetsPx.map(() => null);
  const top = scroller.getBoundingClientRect().top;
  const settled = offsetsPx.map(() => false);
  let pending = offsetsPx.length;
  for (const child of scroller.querySelectorAll(`[${ROW_KEY_ATTRIBUTE}]`)) {
    const row = rowByKey.get(child.getAttribute(ROW_KEY_ATTRIBUTE) ?? "");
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
  rowByKey: ReadonlyMap<string, number>,
  offsetPx: number,
): number | null {
  return rowsAtOffsets(scroller, rowByKey, [offsetPx])[0] ?? null;
}

/**
 * Hands a wheel turned over the rail to the transcript: the rail stands beside
 * the scroller, not in it, so the wheel would otherwise scroll nothing. One
 * move per event: a trackpad sends many small ones. A pinch (`ctrlKey`) is left
 * to the page's zoom. Returns whether it was handed over, so the caller can
 * keep it from scrolling an ancestor as well.
 */
export function forwardWheel(transcript: TranscriptScroll, event: WheelEvent): boolean {
  const { scroller } = transcript;
  if (event.ctrlKey || event.deltaY === 0 || !scroller) return false;
  transcript.scrollBy(wheelPixels(event.deltaY, event.deltaMode, scroller.clientHeight));
  return true;
}
