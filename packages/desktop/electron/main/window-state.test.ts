import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rectangle } from "electron";
import {
  createWindowStateNotices,
  DEFAULT_WINDOW_SIZE,
  readWindowState,
  trackWindowState,
  windowPlacement,
  windowPositionApplies,
  writeWindowState,
  type TrackedWindow,
  type WindowState,
  type WindowStateTrackerOptions,
} from "./window-state";

const laptop: Rectangle = { x: 0, y: 25, width: 1512, height: 920 };
const external: Rectangle = { x: 1512, y: 0, width: 2560, height: 1415 };

function saved(bounds: Rectangle, flags: Partial<WindowState> = {}): WindowState {
  return { version: 1, bounds, maximized: false, fullScreen: false, ...flags };
}

describe("windowPlacement", () => {
  it("opens at the default size, centered, when nothing is saved", () => {
    expect(windowPlacement(null, [laptop], laptop, true)).toEqual({
      ...DEFAULT_WINDOW_SIZE,
      maximized: false,
      fullScreen: false,
    });
  });

  it("restores the saved size and position on a display that is still there", () => {
    const state = saved({ x: 1700, y: 100, width: 1600, height: 1000 }, { maximized: true });
    expect(windowPlacement(state, [laptop, external], laptop, true)).toEqual({
      x: 1700,
      y: 100,
      width: 1600,
      height: 1000,
      maximized: true,
      fullScreen: false,
    });
  });

  it("centers the window on the primary display when its display is gone", () => {
    const state = saved({ x: 1700, y: 100, width: 1600, height: 1000 });
    expect(windowPlacement(state, [laptop], laptop, true)).toEqual({
      width: 1512,
      height: 920,
      maximized: false,
      fullScreen: false,
    });
  });

  it("restores only the size where positions do not apply (native Wayland)", () => {
    const state = saved({ x: 40, y: 60, width: 1300, height: 900 }, { fullScreen: true });
    expect(windowPlacement(state, [laptop], laptop, false)).toEqual({
      width: 1300,
      height: 900,
      maximized: false,
      fullScreen: true,
    });
  });

  it("keeps a window larger than its display inside it", () => {
    const state = saved({ x: -50, y: 25, width: 2000, height: 1200 });
    expect(windowPlacement(state, [laptop], laptop, true)).toMatchObject({
      x: 0,
      y: 25,
      width: 1512,
      height: 920,
    });
  });
});

describe("windowPositionApplies", () => {
  it("applies positions on macOS, X11 and XWayland but not native Wayland", () => {
    expect(windowPositionApplies("darwin", "", {})).toBe(true);
    expect(windowPositionApplies("linux", "x11", { WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
    expect(windowPositionApplies("linux", "wayland", {})).toBe(false);
    expect(windowPositionApplies("linux", "auto", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
    expect(windowPositionApplies("linux", "auto", { DISPLAY: ":0" })).toBe(true);
  });
});

describe("window state file", () => {
  let dir: string;
  let file: string;
  let report: ReturnType<typeof vi.fn<(error: Error) => void>>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "window-state-"));
    file = path.join(dir, "window-state.json");
    report = vi.fn<(error: Error) => void>();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  const track = (win: TrackedWindow, opened: Partial<WindowStateTrackerOptions> = {}) =>
    trackWindowState(win, file, { bounds: null, onSaveError: report, ...opened });

  it("round-trips a saved state", () => {
    const state = saved({ x: 10, y: 20, width: 1600, height: 1000 });
    writeWindowState(file, state);
    expect(readWindowState(file, report)).toEqual(state);
    expect(fs.readdirSync(dir)).toEqual(["window-state.json"]);
    expect(report).not.toHaveBeenCalled();
  });

  it("opens at the default silently when nothing was saved yet", () => {
    expect(readWindowState(file, report)).toBeNull();
    expect(report).not.toHaveBeenCalled();
  });

  it("opens at the default and reports a corrupt, invalid or unreadable file", () => {
    fs.writeFileSync(file, "{not json");
    expect(readWindowState(file, report)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ version: 1, bounds: { x: 0 } }));
    expect(readWindowState(file, report)).toBeNull();
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(readWindowState(file, report)).toBeNull();
    expect(report.mock.calls.map(([error]) => error.message)).toEqual([
      expect.stringMatching(/^window-state\.json is not JSON: /),
      expect.stringMatching(/^window-state\.json does not hold a window state: /),
      expect.stringContaining("EISDIR"),
    ]);
  });

  it("saves after moves settle, at once on maximize and before closing", () => {
    vi.useFakeTimers();
    const win = fakeWindow({ x: 0, y: 25, width: 1200, height: 800 });
    track(win);

    win.bounds = { x: 5, y: 30, width: 1600, height: 1000 };
    win.emit("resize");
    win.emit("move");
    expect(fs.existsSync(file)).toBe(false);
    vi.advanceTimersByTime(500);
    expect(readWindowState(file, report)?.bounds).toEqual(win.bounds);

    win.maximized = true;
    win.emit("maximize");
    expect(readWindowState(file, report)?.maximized).toBe(true);

    win.maximized = false;
    win.bounds = { x: 7, y: 30, width: 1400, height: 900 };
    win.emit("close");
    expect(readWindowState(file, report)).toEqual(saved(win.bounds));
  });

  it("does not write the state it saved last again", () => {
    const win = fakeWindow({ x: 5, y: 30, width: 1600, height: 1000 });
    track(win);
    win.emit("maximize");
    fs.rmSync(file);
    win.emit("close");
    expect(fs.existsSync(file)).toBe(false);

    win.maximized = true;
    win.emit("maximize");
    expect(readWindowState(file, report)?.maximized).toBe(true);
  });

  it("reports a failed save, keeps the window going and saves again later", () => {
    const blocked = path.join(dir, "not-a-directory");
    fs.writeFileSync(blocked, "");
    const win = fakeWindow({ x: 5, y: 30, width: 1600, height: 1000 });
    const onSaveError = vi.fn<(error: Error) => void>();
    trackWindowState(win, path.join(blocked, "window-state.json"), {
      bounds: null,
      onSaveError,
    });

    expect(() => win.emit("maximize")).not.toThrow();
    expect(onSaveError).toHaveBeenCalledTimes(1);

    fs.rmSync(blocked);
    win.emit("close");
    expect(onSaveError).toHaveBeenCalledTimes(1);
    expect(readWindowState(path.join(blocked, "window-state.json"), report)).toEqual(
      saved(win.bounds),
    );
  });

  it("leaves no temporary file behind when the save cannot replace the file", () => {
    fs.mkdirSync(file);
    fs.writeFileSync(path.join(file, "blocker"), "");
    expect(() =>
      writeWindowState(file, saved({ x: 5, y: 30, width: 1600, height: 1000 })),
    ).toThrow();
    expect(fs.readdirSync(dir)).toEqual(["window-state.json"]);
  });

  it("keeps the bounds from before full screen", () => {
    const win = fakeWindow({ x: 5, y: 30, width: 1600, height: 1000 });
    track(win);
    win.emit("maximize");
    win.fullScreen = true;
    win.bounds = { x: 0, y: 0, width: 1512, height: 982 };
    win.emit("enter-full-screen");
    expect(readWindowState(file, report)).toEqual(
      saved({ x: 5, y: 30, width: 1600, height: 1000 }, { fullScreen: true }),
    );
  });

  it("keeps the app's background for the next launch", () => {
    const bounds = { x: 5, y: 30, width: 1600, height: 1000 };
    const tracker = track(fakeWindow(bounds), { bounds, background: "#131416" });
    tracker.setBackground("#fafafa");
    expect(readWindowState(file, report)).toEqual({ ...saved(bounds), background: "#fafafa" });
    fs.writeFileSync(file, JSON.stringify({ ...saved(bounds), background: "red" }));
    expect(readWindowState(file, report)).toBeNull();
  });
});

describe("window state notices", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hands the first failure of each kind to the renderer once, and logs them all", () => {
    const announce = vi.fn<() => void>();
    const notices = createWindowStateNotices(announce);

    notices.report("read", new Error("window-state.json is not JSON"));
    notices.report("save", fsError("EACCES", "EACCES: permission denied, open '/home/me/x.tmp'"));
    notices.report("save", fsError("EACCES", "EACCES again"));

    expect(announce).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledTimes(3);
    expect(notices.drain()).toEqual([
      { failure: "read", message: "window-state.json is not JSON" },
      { failure: "save", message: "window-state.json: EACCES" },
    ]);
    expect(notices.drain()).toEqual([]);
    notices.report("read", new Error("still not JSON"));
    expect(notices.drain()).toEqual([]);
    expect(announce).toHaveBeenCalledTimes(2);
  });
});

function fakeWindow(bounds: Rectangle): TrackedWindow & {
  bounds: Rectangle;
  maximized: boolean;
  fullScreen: boolean;
  emit: (event: string) => void;
} {
  const listeners = new Map<string, (() => void)[]>();
  const win = {
    bounds,
    maximized: false,
    fullScreen: false,
    getNormalBounds: () => win.bounds,
    isMaximized: () => win.maximized,
    isFullScreen: () => win.fullScreen,
    isDestroyed: () => false,
    on: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return win;
    },
    emit: (event: string) => listeners.get(event)?.forEach((listener) => listener()),
  };
  return win;
}

function fsError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
