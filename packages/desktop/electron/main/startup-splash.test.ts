import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { SplashHandle } from "./splash";
import type { StartupRecoveryState } from "./startup-recovery";
import { createStartupSplash, type StartupSplash } from "./startup-splash";

interface FakeSplash {
  handle: SplashHandle;
  shown: string[];
  userClose: () => void;
}

function fakeSplash(): FakeSplash {
  const shown: string[] = [];
  let onUserClose = (): void => undefined;
  const handle: SplashHandle = {
    window: { isVisible: () => true } as unknown as BrowserWindow,
    setPhase: (phase, detail) => shown.push(`phase ${phase}${detail ? ` ${detail}` : ""}`),
    setError: (title) => shown.push(`error ${title}`),
    close: () => shown.push("closed"),
    onUserClose: (handler) => {
      onUserClose = handler;
    },
    onAction: () => undefined,
  };
  return { handle, shown, userClose: () => onUserClose() };
}

const recovery = {
  title: "Cadencr couldn't start",
  detail: "Port in use",
  actions: [],
} as unknown as StartupRecoveryState;

describe("startup splash", () => {
  let opened: FakeSplash[];
  let quitting: boolean;
  let quit: ReturnType<typeof vi.fn<() => void>>;
  let splash: StartupSplash;

  beforeEach(() => {
    vi.useFakeTimers();
    opened = [];
    quitting = false;
    quit = vi.fn<() => void>();
    splash = createStartupSplash({
      open: () => {
        const next = fakeSplash();
        opened.push(next);
        return next.handle;
      },
      quit,
      mayOpen: () => !quitting,
      runRecoveryAction: () => Promise.resolve(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never builds the splash when the app shows before the delay", () => {
    splash.schedule(1_500);
    vi.advanceTimersByTime(1_499);
    splash.close();
    vi.advanceTimersByTime(10_000);
    expect(opened).toEqual([]);
    expect(splash.visibleWindow()).toBeNull();
  });

  it("opens a slow start on the service's latest phase, then closes it for the app", () => {
    splash.schedule(1_500);
    splash.setPhase("migrating", "3/7");
    vi.advanceTimersByTime(1_500);
    splash.setPhase("starting");
    splash.close();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.shown).toEqual(["phase migrating 3/7", "phase starting", "closed"]);
  });

  it("shows a failure at once, without waiting for the delay", () => {
    splash.schedule(1_500);
    expect(splash.showError(recovery)).toBe(true);
    expect(opened[0]?.shown).toEqual(["phase starting", "error Cadencr couldn't start"]);
    vi.advanceTimersByTime(1_500);
    expect(opened).toHaveLength(1);
  });

  it("leaves a failure before the splash was due, or after it was closed, to the caller", () => {
    expect(splash.showError(recovery)).toBe(false);

    splash.schedule(0);
    vi.advanceTimersByTime(0);
    opened[0]?.userClose();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(splash.showError(recovery)).toBe(false);
    expect(opened).toHaveLength(1);
  });

  it("opens nothing once the app has shown", () => {
    splash.close();
    splash.schedule(0);
    vi.advanceTimersByTime(0);
    expect(splash.showError(recovery)).toBe(false);
    expect(opened).toEqual([]);
  });

  it("opens nothing while the app exits", () => {
    splash.schedule(1_500);
    quitting = true;
    vi.advanceTimersByTime(1_500);
    expect(opened).toEqual([]);
  });
});
