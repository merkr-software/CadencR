import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rectangle } from "electron";

const electron = vi.hoisted(() => ({
  userData: "",
  calls: [] as string[],
  windows: [] as FakeBrowserWindow[],
}));

interface FakeBrowserWindow {
  options: { width: number; height: number; x?: number; y?: number; backgroundColor: string };
  emit: (event: string) => void;
}

vi.mock("electron", () => {
  class BrowserWindow {
    private readonly listeners = new Map<string, (() => void)[]>();
    private maximized = false;
    private readonly normal: Rectangle;
    constructor(readonly options: FakeBrowserWindow["options"]) {
      this.normal = { x: options.x ?? 0, y: options.y ?? 0, ...options };
      electron.windows.push(this);
    }
    getNormalBounds = (): Rectangle => this.normal;
    isMaximized = (): boolean => this.maximized;
    isFullScreen = (): boolean => false;
    isDestroyed = (): boolean => false;
    on(event: string, listener: () => void): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }
    emit(event: string): void {
      this.listeners.get(event)?.forEach((listener) => listener());
    }
    setBackgroundColor = (color: string): void => {
      electron.calls.push(`background ${color}`);
    };
    maximize = (): void => {
      electron.calls.push("maximize");
      this.maximized = true;
      this.emit("maximize");
    };
    show = (): void => {
      electron.calls.push("show");
    };
    setFullScreen = (): void => {
      electron.calls.push("fullScreen");
    };
  }
  const workArea = { x: 0, y: 25, width: 1512, height: 920 };
  return {
    app: {
      getPath: () => electron.userData,
      getAppPath: () => "/app",
      isPackaged: false,
      commandLine: { getSwitchValue: () => "" },
    },
    BrowserWindow,
    nativeTheme: { shouldUseDarkColors: true },
    screen: { getAllDisplays: () => [{ workArea }], getPrimaryDisplay: () => ({ workArea }) },
  };
});

import { createMainBrowserWindow } from "./main-window";
import {
  readWindowState,
  writeWindowState,
  type WindowState,
  type WindowStateNotices,
} from "./window-state";

const maximizedState: WindowState = {
  version: 1,
  bounds: { x: 40, y: 60, width: 1300, height: 800 },
  maximized: true,
  fullScreen: false,
  background: "#131416",
};

describe("main window", () => {
  let stateFile: string;
  let notices: WindowStateNotices & { reported: string[] };

  beforeEach(() => {
    electron.userData = fs.mkdtempSync(path.join(os.tmpdir(), "cadencr-main-window-"));
    electron.calls = [];
    electron.windows = [];
    stateFile = path.join(electron.userData, "window-state.json");
    writeWindowState(stateFile, maximizedState);
    const reported: string[] = [];
    notices = {
      reported,
      report: (failure, error) => reported.push(`${failure}: ${error.message}`),
      drain: () => [],
    };
  });

  afterEach(() => {
    fs.rmSync(electron.userData, { recursive: true, force: true });
  });

  it("opens hidden where it was left, on the saved background", () => {
    createMainBrowserWindow(notices);
    expect(electron.windows[0]?.options).toMatchObject({
      x: 40,
      y: 60,
      width: 1300,
      height: 800,
      backgroundColor: "#131416",
    });
    expect(electron.calls).toEqual([]);
    expect(notices.reported).toEqual([]);
  });

  it("opens at the default and tells the user when the saved state is corrupt", () => {
    fs.writeFileSync(stateFile, "{not json");
    createMainBrowserWindow(notices);
    expect(electron.windows[0]?.options).toMatchObject({ width: 1200, height: 800 });
    expect(notices.reported).toEqual([
      expect.stringMatching(/^read: window-state\.json is not JSON: /),
    ]);
  });

  it("keeps the saved state when it closes before showing", () => {
    createMainBrowserWindow(notices);
    electron.windows[0]?.emit("close");
    expect(readWindowState(stateFile, fail)).toEqual(maximizedState);
  });

  it("shows maximized on the app's background, then saves that background", () => {
    const main = createMainBrowserWindow(notices);
    main.reveal("#fafafb");
    main.reveal("#000000");
    expect(electron.calls).toEqual(["background #fafafb", "maximize", "show"]);
    expect(main.isRevealed()).toBe(true);
    expect(readWindowState(stateFile, fail)).toEqual({ ...maximizedState, background: "#fafafb" });
  });
});

function fail(error: Error): never {
  throw error;
}
