import { parseUTCDateTime } from "@/lib/date-utils";

/**
 * Pacing for streamed markdown that arrives in bursts.
 *
 * Providers do not always stream evenly. Claude, for one, withholds the first
 * ~2 000 characters of a reply that follows thinking, then writes them to its
 * stdout within a few milliseconds: shown as they arrive, ~30 lines would land
 * in one frame after seconds of silence. A single update larger than
 * `REVEAL_SNAP_CHARS` is such a burst: it is revealed at an even speed and is
 * all on screen, with whatever arrived meanwhile, about `REVEAL_CATCH_UP_MS`
 * later. Ordinary flow, however fast, comes in smaller updates and is shown as
 * it comes, so pacing never leaves the text more than about a second behind.
 */

/** An update this small is ordinary token flow, shown as it comes. */
export const REVEAL_SNAP_CHARS = 160;

/** A burst of any size is fully revealed in about this long. */
export const REVEAL_CATCH_UP_MS = 1000;

/**
 * Slowest reveal, in characters per millisecond: several times faster than a
 * model streams (~0.25), so a small burst is never shown slower than ordinary
 * text.
 */
export const REVEAL_MIN_CHARS_PER_MS = 1;

/** Shortest delay between two publishes while a burst is being revealed. */
export const REVEAL_TICK_MS = 50;

/**
 * A block mounted this soon after it started streaming reveals its content
 * from the start: it was created by the burst itself. Older content (a
 * conversation opened mid-stream) is shown as it is.
 */
export const REVEAL_FRESH_BLOCK_MS = 2000;

/** How far a cut may move forward to end on a whole word. */
const WORD_END_SEARCH_CHARS = 24;

/** The burst being revealed. */
export interface RevealPace {
  /** When the last step was taken: the next one covers the time since. */
  from: number;
  /** When all the text must be on screen. */
  deadline: number;
}

/** Whether going from `previous` to `next` in one update is a burst. */
export function isBurst(previous: string, next: string): boolean {
  return next.length - previous.length > REVEAL_SNAP_CHARS && next.startsWith(previous);
}

/**
 * Pace for a burst received at `now`. A burst received while another is being
 * revealed pushes the deadline back. A new one counts one tick as already
 * elapsed, so its first slice shows at once.
 */
export function paceBurst(pace: RevealPace | null, now: number): RevealPace {
  const deadline = now - REVEAL_TICK_MS + REVEAL_CATCH_UP_MS;
  if (pace) return { from: pace.from, deadline: Math.max(pace.deadline, deadline) };
  return { from: now - REVEAL_TICK_MS, deadline };
}

/**
 * Length of `text` to show at `now` when `shown` characters of it are on
 * screen: each step reveals the share of the hidden text that the time since
 * the last step is of the time left, so the reveal runs at an even speed and
 * ends by the deadline, however long each publish took to render and however
 * much text kept arriving.
 */
export function pacedRevealLength(
  text: string,
  shown: number,
  now: number,
  pace: RevealPace,
): number {
  const elapsed = Math.max(0, now - pace.from);
  const span = pace.deadline - pace.from;
  const share = elapsed < span ? elapsed / span : 1;
  const step = Math.max(
    1,
    Math.round((text.length - shown) * share),
    Math.round(REVEAL_MIN_CHARS_PER_MS * elapsed),
  );
  return wordEnd(text, shown + step);
}

/** Whether a block that started streaming at `startedAt` is still new at `now`. */
export function isFreshBlock(startedAt: string | undefined, now: number): boolean {
  if (startedAt === undefined) return false;
  const age = now - parseUTCDateTime(startedAt).getTime();
  return age >= 0 && age < REVEAL_FRESH_BLOCK_MS;
}

/**
 * Move a cut at `at` forward to the end of the word it falls in, so a word
 * never shows half written. Past a short search (a URL, a long code token)
 * the cut stays, without splitting a surrogate pair.
 */
function wordEnd(text: string, at: number): number {
  if (at >= text.length) return text.length;
  const limit = Math.min(text.length, at + WORD_END_SEARCH_CHARS);
  for (let index = at; index < limit; index++) {
    if (/\s/.test(text.charAt(index))) return index;
  }
  return isHighSurrogate(text.charCodeAt(at - 1)) ? at + 1 : at;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
