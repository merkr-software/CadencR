import { describe, expect, it } from "vitest";
import {
  REVEAL_CATCH_UP_MS,
  REVEAL_FRESH_BLOCK_MS,
  REVEAL_MIN_CHARS_PER_MS,
  REVEAL_SNAP_CHARS,
  REVEAL_TICK_MS,
  isBurst,
  isFreshBlock,
  paceBurst,
  pacedRevealLength,
  type RevealPace,
} from "./stream-reveal-pace";

interface Reveal {
  /** When the last of the text showed, from the burst. */
  doneAt: number;
  deadline: number;
  /** The length shown after each step. */
  lengths: number[];
}

/**
 * Reveal a burst received at 0, a step every `stepMs` (longer when publishes
 * are slow to render), while `inflowPerMs` more characters keep arriving.
 */
function reveal(burst: number, { stepMs = REVEAL_TICK_MS, inflowPerMs = 0 } = {}): Reveal {
  const pace: RevealPace = paceBurst(null, 0);
  const lengths: number[] = [];
  let shown = 0;
  let now = 0;
  for (;;) {
    const text = "word ".repeat(Math.ceil((burst + inflowPerMs * now) / 5));
    shown = pacedRevealLength(text, shown, now, pace);
    lengths.push(shown);
    if (shown >= text.length) return { doneAt: now, deadline: pace.deadline, lengths };
    pace.from = now;
    now += stepMs;
  }
}

describe("isBurst", () => {
  it("is an update larger than ordinary token flow that extends the text", () => {
    const before = "intro ";
    expect(isBurst(before, before + "x".repeat(REVEAL_SNAP_CHARS + 1))).toBe(true);
    expect(isBurst(before, before + "x".repeat(REVEAL_SNAP_CHARS))).toBe(false);
    expect(isBurst(before, "replaced ".repeat(40))).toBe(false);
  });
});

describe("paceBurst", () => {
  it("shows a new burst's first slice at once and the rest within the catch-up time", () => {
    const pace = paceBurst(null, 10_000);
    expect(pace.from).toBe(10_000 - REVEAL_TICK_MS);
    expect(pace.deadline - pace.from).toBe(REVEAL_CATCH_UP_MS);
  });

  it("pushes the deadline back for a burst received while revealing another", () => {
    const first = paceBurst(null, 0);
    const second = paceBurst({ ...first, from: 400 }, 500);
    expect(second.from).toBe(400);
    expect(second.deadline).toBe(500 - REVEAL_TICK_MS + REVEAL_CATCH_UP_MS);
    // An earlier deadline never cuts the reveal short.
    expect(paceBurst({ from: 0, deadline: 5_000 }, 500).deadline).toBe(5_000);
  });
});

describe("pacedRevealLength", () => {
  it("clears a burst by its deadline, whatever its size", () => {
    for (const size of [2_000, 8_000, 30_000]) {
      const { doneAt, deadline } = reveal(size);
      expect(doneAt).toBeGreaterThanOrEqual(deadline - REVEAL_TICK_MS);
      expect(doneAt).toBeLessThanOrEqual(deadline);
    }
  });

  it("clears a burst by its deadline however far apart slow renders push the steps", () => {
    for (const stepMs of [REVEAL_TICK_MS, 80, 160, 400]) {
      const { doneAt, deadline } = reveal(2_000, { stepMs });
      expect(doneAt).toBeLessThan(deadline + stepMs);
    }
  });

  it("clears the text that keeps arriving behind a burst by the same deadline", () => {
    for (const inflowPerMs of [0.3, 2]) {
      const { doneAt, deadline } = reveal(2_000, { inflowPerMs, stepMs: 80 });
      expect(doneAt).toBeLessThan(deadline + 80);
    }
  });

  it("reveals a small burst at no less than the minimum speed", () => {
    const { doneAt } = reveal(200);
    expect(doneAt).toBeLessThanOrEqual(200 / REVEAL_MIN_CHARS_PER_MS);
  });

  it("unrolls a burst evenly to its last word instead of fast then slow", () => {
    for (const size of [400, 2_000]) {
      const { lengths } = reveal(size);
      const steps = lengths.map((length, index) => length - (lengths[index - 1] ?? 0));
      // Every step but the last, which takes what remains, is within a word.
      const body = steps.slice(0, -1);
      expect(Math.max(...body) - Math.min(...body)).toBeLessThanOrEqual(5);
      expect(steps.at(-1)).toBeLessThanOrEqual(Math.max(...body) + 5);
    }
  });

  it("cuts at the end of a word", () => {
    const text = "abcdefghij ".repeat(200);
    const length = pacedRevealLength(text, 0, 0, paceBurst(null, 0));
    expect(text.charAt(length)).toBe(" ");
  });

  it("never splits a surrogate pair in a long run without spaces", () => {
    const text = "😀".repeat(1_000);
    const pace = paceBurst(null, 0);
    let length = 0;
    for (let now = 0; length < text.length; now += REVEAL_TICK_MS) {
      length = pacedRevealLength(text, length, now, pace);
      pace.from = now;
      expect(length % 2).toBe(0);
    }
  });
});

describe("isFreshBlock", () => {
  const now = Date.parse("2026-12-11T10:00:00.000Z");

  it("is fresh only within the window after the block started", () => {
    expect(isFreshBlock("2026-12-11T10:00:00.000Z", now)).toBe(true);
    expect(isFreshBlock(new Date(now - REVEAL_FRESH_BLOCK_MS + 1).toISOString(), now)).toBe(true);
    expect(isFreshBlock(new Date(now - REVEAL_FRESH_BLOCK_MS).toISOString(), now)).toBe(false);
  });

  it("reads a database timestamp without a zone as UTC", () => {
    expect(isFreshBlock("2026-12-11 09:59:59", now)).toBe(true);
  });

  it("is not fresh without a valid past start", () => {
    expect(isFreshBlock(undefined, now)).toBe(false);
    expect(isFreshBlock("not a date", now)).toBe(false);
    // A clock ahead of ours (another device) never makes old text replay.
    expect(isFreshBlock(new Date(now + 60_000).toISOString(), now)).toBe(false);
  });
});
