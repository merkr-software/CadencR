import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStartupReveal,
  REVEAL_FALLBACK_MS,
  SPLASH_DELAY_MS,
  splashDelayMs,
  type RevealableWindow,
} from "./startup-reveal";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fakeMain(id: number): RevealableWindow & { reveals: (string | null)[] } {
  const reveals: (string | null)[] = [];
  return {
    win: { webContents: { id } },
    reveals,
    reveal: (background) => reveals.push(background),
    isRevealed: () => reveals.length > 0,
  };
}

describe("startup reveal", () => {
  it("shows the window once, on its renderer's first frame and background", () => {
    const onRevealed = vi.fn();
    const reveal = createStartupReveal({ onRevealed });
    const main = fakeMain(7);
    reveal.track(main);
    expect(reveal.shown()).toBeNull();

    reveal.firstFrame({ id: 7 }, "#131416");
    reveal.firstFrame({ id: 7 }, "#ffffff");
    expect(main.reveals).toEqual(["#131416"]);
    expect(onRevealed).toHaveBeenCalledTimes(1);
    expect(reveal.shown()).toBe(main);
  });

  it("ignores another sender and drops an invalid background", () => {
    const reveal = createStartupReveal({ onRevealed: () => undefined });
    const main = fakeMain(7);
    reveal.track(main);
    reveal.firstFrame({ id: 8 }, "#131416");
    expect(main.reveals).toEqual([]);
    reveal.firstFrame({ id: 7 }, "url(javascript:alert(1))");
    expect(main.reveals).toEqual([null]);
  });

  it("shows a silent renderer's window only after the service is up and the fallback delay", () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reveal = createStartupReveal({ onRevealed: () => undefined });
    const main = fakeMain(1);
    reveal.track(main);
    vi.advanceTimersByTime(REVEAL_FALLBACK_MS * 3);
    expect(main.reveals).toEqual([]);

    reveal.runtimeReady();
    vi.advanceTimersByTime(REVEAL_FALLBACK_MS - 1);
    expect(main.reveals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(main.reveals).toEqual([null]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("arms the fallback at once for a window reopened after startup", () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reveal = createStartupReveal({ onRevealed: () => undefined });
    const first = fakeMain(1);
    reveal.track(first);
    reveal.runtimeReady();
    reveal.firstFrame({ id: 1 }, null);

    const reopened = fakeMain(2);
    reveal.track(reopened);
    expect(reveal.shown()).toBeNull();
    // A late frame from the closed window's renderer shows nothing.
    reveal.firstFrame({ id: 1 }, null);
    expect(reopened.reveals).toEqual([]);
    vi.advanceTimersByTime(REVEAL_FALLBACK_MS);
    expect(reopened.reveals).toEqual([null]);
  });

  it("forgets a closed window: none is shown, and its fallback never fires", () => {
    vi.useFakeTimers();
    const onRevealed = vi.fn();
    const reveal = createStartupReveal({ onRevealed });
    const shownThenClosed = fakeMain(1);
    reveal.track(shownThenClosed);
    reveal.firstFrame({ id: 1 }, null);
    reveal.forget(shownThenClosed);
    expect(reveal.shown()).toBeNull();

    const closedHidden = fakeMain(2);
    reveal.track(closedHidden);
    reveal.runtimeReady();
    reveal.forget(closedHidden);
    vi.advanceTimersByTime(REVEAL_FALLBACK_MS);
    expect(closedHidden.reveals).toEqual([]);
    expect(onRevealed).toHaveBeenCalledTimes(1);
  });

  it("keeps the splash when the window it reveals is already destroyed", () => {
    const onRevealed = vi.fn();
    const reveal = createStartupReveal({ onRevealed });
    reveal.track({
      win: { webContents: { id: 3 } },
      reveal: () => undefined,
      isRevealed: () => false,
    });
    reveal.firstFrame({ id: 3 }, null);
    expect(onRevealed).not.toHaveBeenCalled();
  });

  it("starts the splash delay at launch, not at bootstrap", () => {
    expect(splashDelayMs(0.3)).toBe(SPLASH_DELAY_MS - 300);
    expect(splashDelayMs(5)).toBe(0);
  });
});
