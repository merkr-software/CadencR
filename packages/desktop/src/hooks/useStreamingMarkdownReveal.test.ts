// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode, createElement, type ReactNode } from "react";
import { renderHook, act } from "@testing-library/react";
import { useStreamingMarkdownReveal, type RevealOrigin } from "./useStreamingMarkdownReveal";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset.animations;
});

interface Props {
  c: string;
  a: boolean;
  origin?: RevealOrigin;
}

function renderReveal(
  initialProps: Props,
  wrapper?: (props: { children: ReactNode }) => ReactNode,
) {
  return renderHook(({ c, a, origin }: Props) => useStreamingMarkdownReveal(c, a, origin), {
    initialProps,
    wrapper,
  });
}

/** ~2 000 characters of prose, the size of the bursts Claude sends after thinking. */
const BURST = "word ".repeat(400);

let blockCount = 0;

/** A block that started streaming `ageMs` ago. */
function blockOrigin(ageMs = 0): RevealOrigin {
  blockCount += 1;
  return { blockId: `block-${blockCount}`, startedAt: new Date(Date.now() - ageMs).toISOString() };
}

function activityWrapper(active: boolean) {
  const activity = createWorkspaceActivity(active);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(WorkspaceActivityProvider, { value: activity }, children);
  return { activity, wrapper };
}

/** Run `body` while the window reports itself hidden. */
function whileWindowHidden(body: () => void): void {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    body();
  } finally {
    hidden.mockRestore();
  }
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** Every text published while advancing `ms` in `step` increments. */
function collectWhileAdvancing(read: () => string, ms: number, step = 10): string[] {
  const seen = [read()];
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    advance(step);
    if (read() !== seen.at(-1)) seen.push(read());
  }
  return seen;
}

describe("useStreamingMarkdownReveal: re-parse throttle", () => {
  it("passes content through immediately when not streaming", () => {
    const { result, rerender } = renderReveal({ c: "a", a: false });
    expect(result.current).toEqual({ text: "a", live: false });
    rerender({ c: "abc", a: false });
    expect(result.current).toEqual({ text: "abc", live: false });
  });

  it("throttles rapid updates while streaming, then catches up on the trailing edge", () => {
    const { result, rerender } = renderReveal({ c: "a", a: true });
    // The initial content shows immediately.
    expect(result.current).toEqual({ text: "a", live: true });

    // Bursts within the 100ms window do not advance the parsed content.
    rerender({ c: "ab", a: true });
    rerender({ c: "abc", a: true });
    rerender({ c: "abcd", a: true });
    expect(result.current.text).toBe("a");

    // The trailing timer flushes the latest content once the window elapses.
    advance(100);
    expect(result.current.text).toBe("abcd");
  });

  it("flushes to the latest content immediately when streaming stops", () => {
    const { result, rerender } = renderReveal({ c: "a", a: true });
    rerender({ c: "ab", a: true }); // buffered, not yet shown
    expect(result.current.text).toBe("a");

    // Turn stops: the final content must appear without waiting for the timer.
    rerender({ c: "abcdef", a: false });
    expect(result.current).toEqual({ text: "abcdef", live: false });
  });

  it("never publishes synchronously from the effect, even when the window is overdue", () => {
    const { result, rerender } = renderReveal({ c: "a", a: true });
    // Let the 100ms window fully elapse.
    advance(150);

    // An overdue update is deferred to a 0ms timer task, not published from
    // the passive effect (a pending default-lane update at the tail of a sync
    // commit is what trips React's nested-update counter — error #185).
    rerender({ c: "ab", a: true });
    expect(result.current.text).toBe("a");
    advance(0);
    expect(result.current.text).toBe("ab");
  });

  it("shows fresh content when a stream restarts after inactive changes", () => {
    const { result, rerender } = renderReveal({ c: "a", a: true });
    rerender({ c: "ab", a: false }); // stream stops
    rerender({ c: "edited", a: false }); // content changes while inactive
    rerender({ c: "edited", a: true }); // stream restarts
    expect(result.current.text).toBe("edited"); // no stale "a" flash
  });

  it("keeps publishing when StrictMode replays the effects of a block mounted mid-stream", () => {
    // A block created by `content_block_start` mounts already streaming. Its
    // effects then run, are torn down and run again (StrictMode, or any
    // disconnect/reconnect of a kept fiber): the replay must re-arm the timer
    // instead of trusting the one the teardown cancelled.
    const { result, rerender } = renderReveal({ c: "a", a: true }, StrictMode);
    rerender({ c: "ab", a: true });
    rerender({ c: "abc", a: true });
    advance(100);
    expect(result.current.text).toBe("abc");

    rerender({ c: "abcd", a: true });
    advance(100);
    expect(result.current.text).toBe("abcd");
  });

  it("leaves no pending publish once streaming stops", () => {
    const { result, rerender } = renderReveal({ c: "a", a: true });
    rerender({ c: "ab", a: true }); // trailing timer armed
    rerender({ c: "abc", a: false });
    expect(result.current.text).toBe("abc");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useStreamingMarkdownReveal: bursts", () => {
  it("reveals a burst evenly over about a second instead of in one frame", () => {
    const { result, rerender } = renderReveal({ c: "Intro ", a: true });
    const content = `Intro ${BURST}`;
    rerender({ c: content, a: true });

    const seen = collectWhileAdvancing(() => result.current.text, 1200);
    // Never more than a few lines at once: ~2 000 characters take ~20 publishes.
    expect(seen.length).toBeGreaterThanOrEqual(15);
    const steps = seen.slice(1).map((text, index) => text.length - (seen[index]?.length ?? 0));
    expect(Math.max(...steps)).toBeLessThan(300);
    for (const text of seen) expect(content.startsWith(text)).toBe(true);
    expect(seen.at(-1)).toBe(content);
  });

  it("is fully revealed within about a second, whatever the burst size", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    const content = BURST.repeat(3);
    rerender({ c: content, a: true });
    advance(900);
    expect(result.current.text.length).toBeLessThan(content.length);
    advance(400);
    expect(result.current.text).toBe(content);
  });

  it("shows ordinary token flow as it comes, with no added lag", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    let content = "";
    for (let delta = 0; delta < 40; delta++) {
      content += "one tok ";
      rerender({ c: content, a: true });
      advance(25);
    }
    advance(100);
    expect(result.current.text).toBe(content);
    // At the throttle's own cadence, never behind by more than one window.
    rerender({ c: `${content}next `, a: true });
    advance(100);
    expect(result.current.text).toBe(`${content}next `);
  });

  it("never falls behind a fast steady flow", () => {
    // ~2 characters per millisecond, delivered once per frame: no update is a
    // burst, so the text trails only by the re-parse window.
    const { result, rerender } = renderReveal({ c: "", a: true });
    let content = "";
    let worstLag = 0;
    for (let frame = 0; frame < 180; frame++) {
      content += "fast tok".repeat(4);
      rerender({ c: content, a: true });
      advance(16);
      worstLag = Math.max(worstLag, content.length - result.current.text.length);
    }
    expect(worstLag).toBeLessThanOrEqual(240);
    advance(100);
    expect(result.current.text).toBe(content);
  });

  it("reveals a burst received mid-stream and catches up with the flow behind it", () => {
    const { result, rerender } = renderReveal({ c: "Intro ", a: true });
    let content = `Intro ${BURST}`;
    rerender({ c: content, a: true });
    const lags: number[] = [];
    for (let elapsed = 0; elapsed < 1200; elapsed += 25) {
      content += "one tok ";
      rerender({ c: content, a: true });
      advance(25);
      lags.push(content.length - result.current.text.length);
    }
    // Paced at first, then no further behind than ordinary flow.
    expect(lags[10]).toBeGreaterThan(500);
    expect(Math.max(...lags.slice(-4))).toBeLessThanOrEqual(50);
  });

  it("never replays the text that piled up while the window was hidden", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    let content = "";
    whileWindowHidden(() => {
      content += "word ".repeat(40);
      rerender({ c: content, a: true });
      advance(100);
    });
    // The first update once visible carries everything the hidden window held
    // back: it is not a burst to reveal.
    content += "word ".repeat(200);
    rerender({ c: content, a: true });
    advance(100);
    expect(result.current.text).toBe(content);

    // The next one is paced again.
    content += BURST;
    rerender({ c: content, a: true });
    advance(200);
    expect(result.current.text.length).toBeLessThan(content.length);
  });

  it("ends every revealed slice on a whole word", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    const seen = collectWhileAdvancing(() => result.current.text, 1200);
    for (const text of seen.slice(0, -1)) {
      expect(text === "" || BURST.charAt(text.length) === " ").toBe(true);
    }
  });

  it("keeps revealing a burst after the stream ends, then settles", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    advance(200);
    rerender({ c: BURST, a: false });
    expect(result.current.live).toBe(true);
    expect(result.current.text.length).toBeLessThan(BURST.length);

    advance(1200);
    expect(result.current).toEqual({ text: BURST, live: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reveals a burst that arrives with the end of the stream", () => {
    const { result, rerender } = renderReveal({ c: "Intro ", a: true });
    rerender({ c: `Intro ${BURST}`, a: false });
    expect(result.current.live).toBe(true);
    expect(result.current.text.length).toBeLessThan(200);
    advance(1200);
    expect(result.current).toEqual({ text: `Intro ${BURST}`, live: false });
  });

  it("carries on revealing a burst when the stream resumes during its end", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    advance(200);
    rerender({ c: BURST, a: false });
    const shown = result.current.text.length;
    rerender({ c: BURST, a: true });
    expect(result.current.text.length).toBe(shown);
    advance(1200);
    expect(result.current.text).toBe(BURST);
  });

  it("shows a burst that comes with a stream resuming whole, and paces the next", () => {
    const { result, rerender } = renderReveal({ c: "Intro ", a: true });
    rerender({ c: "Intro ", a: false });
    rerender({ c: `Intro ${BURST}`, a: true });
    expect(result.current.text).toBe(`Intro ${BURST}`);
    advance(5_000);
    // A later burst starts from its first slice, not from a pace left over.
    rerender({ c: `Intro ${BURST}${BURST}`, a: true });
    advance(60);
    expect(result.current.text.length).toBeLessThan(`Intro ${BURST}`.length + 300);
  });

  it("keeps a message that ended while hidden whole when it renders again", () => {
    const { result, rerender } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    advance(200);
    whileWindowHidden(() => rerender({ c: BURST, a: false }));
    expect(result.current).toEqual({ text: BURST, live: false });
    // Back on screen, any later render (a resize, a resync) keeps it whole.
    rerender({ c: BURST, a: false });
    expect(result.current).toEqual({ text: BURST, live: false });
    rerender({ c: `${BURST}${"more ".repeat(60)}`, a: false });
    expect(result.current).toEqual({ text: `${BURST}${"more ".repeat(60)}`, live: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never animates text added to a block that is not streaming", () => {
    const { result, rerender } = renderReveal({ c: "Intro ", a: false });
    rerender({ c: `Intro ${BURST}`, a: false });
    expect(result.current).toEqual({ text: `Intro ${BURST}`, live: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind when unmounted mid-reveal", () => {
    const { rerender, unmount } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    advance(100);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reveals a block that mounts holding a fresh burst from its first slice", () => {
    const { result } = renderReveal({ c: BURST, a: true, origin: blockOrigin() });
    const first = result.current.text;
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(300);

    advance(1200);
    expect(result.current.text).toBe(BURST);
  });

  it("shows a block mounted mid-stream as it is", () => {
    const origin = blockOrigin(10_000);
    expect(renderReveal({ c: BURST, a: true, origin }).result.current.text).toBe(BURST);
    expect(renderReveal({ c: BURST, a: true }).result.current.text).toBe(BURST);
  });

  it("shows a fresh block whole when it mounts again", () => {
    const origin = blockOrigin();
    const first = renderReveal({ c: BURST, a: true, origin });
    expect(first.result.current.text.length).toBeLessThan(BURST.length);
    first.unmount();
    expect(renderReveal({ c: BURST, a: true, origin }).result.current.text).toBe(BURST);
  });

  it("shows bursts at once in a hidden conversation", () => {
    const { wrapper } = activityWrapper(false);
    const origin = blockOrigin();
    const { result, rerender } = renderReveal({ c: BURST, a: true, origin }, wrapper);
    expect(result.current.text).toBe(BURST);

    rerender({ c: `${BURST}${BURST}`, a: true, origin });
    advance(100);
    expect(result.current.text).toBe(`${BURST}${BURST}`);
  });

  it("finishes a burst at once when its conversation is hidden mid-reveal", () => {
    const { activity, wrapper } = activityWrapper(true);
    const { result, rerender } = renderReveal({ c: "", a: true }, wrapper);
    rerender({ c: BURST, a: true });
    advance(200);
    expect(result.current.text.length).toBeLessThan(BURST.length);

    activity.set(false);
    advance(100);
    expect(result.current.text).toBe(BURST);
  });

  it("shows bursts at once while the window is hidden", () => {
    whileWindowHidden(() => {
      const { result, rerender } = renderReveal({ c: "", a: true });
      rerender({ c: BURST, a: true });
      advance(100);
      expect(result.current.text).toBe(BURST);
    });
  });

  it("shows bursts at once when motion is off", () => {
    document.documentElement.dataset.animations = "off";
    const { result, rerender } = renderReveal({ c: "", a: true });
    rerender({ c: BURST, a: true });
    advance(100);
    expect(result.current.text).toBe(BURST);

    rerender({ c: `${BURST}x`, a: false });
    expect(result.current).toEqual({ text: `${BURST}x`, live: false });
  });
});
