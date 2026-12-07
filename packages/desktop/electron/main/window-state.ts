import fs from "node:fs";
import path from "node:path";
import type { Rectangle } from "electron";
import { z } from "zod";
import { WINDOW_BACKGROUND_PATTERN } from "../../src/shared/first-frame";
import type { WindowStateNotice } from "../../src/shared/window-state-notice";
import { errnoCode } from "./errno";

/** The main window's size when nothing usable is saved. */
export const DEFAULT_WINDOW_SIZE = { width: 1200, height: 800 } as const;
const WINDOW_STATE_FILE = "window-state.json";
const SAVE_DELAY_MS = 500;
/** The part of the title strip that must land on a display for a saved position to be kept. */
const TITLE_STRIP_HEIGHT = 32;
const MIN_VISIBLE_TITLE_WIDTH = 100;

const areaSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const windowStateSchema = z.object({
  version: z.literal(1),
  /** The bounds the window returns to when it leaves maximized or full screen. */
  bounds: areaSchema,
  maximized: z.boolean(),
  fullScreen: z.boolean(),
  /** The app's background when it last opened, so the next window starts on it. */
  background: z.string().regex(WINDOW_BACKGROUND_PATTERN).optional(),
});

export type WindowState = z.infer<typeof windowStateSchema>;

/** Where and how the main window opens. `x`/`y` absent: Electron centers it. */
export interface WindowPlacement {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
  fullScreen: boolean;
}

/**
 * The placement to open at, from the last saved state and the displays present
 * now. A position is kept only when the title strip lands on a display (a
 * monitor unplugged since then centers the window instead), and only where the
 * platform applies window positions at all (not native Wayland, which keeps
 * the size). The size never exceeds the display the window opens on.
 */
export function windowPlacement(
  state: WindowState | null,
  displays: readonly Rectangle[],
  primary: Rectangle,
  positionApplies: boolean,
): WindowPlacement {
  if (!state) return { ...DEFAULT_WINDOW_SIZE, maximized: false, fullScreen: false };
  const { bounds } = state;
  const host = positionApplies
    ? displays.find((area) => titleStripVisible(bounds, area))
    : undefined;
  const area = host ?? primary;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  const placement: WindowPlacement = {
    width,
    height,
    maximized: state.maximized,
    fullScreen: state.fullScreen,
  };
  if (host) {
    placement.x = Math.min(Math.max(bounds.x, host.x), host.x + host.width - width);
    placement.y = Math.min(Math.max(bounds.y, host.y), host.y + host.height - height);
  }
  return placement;
}

function titleStripVisible(bounds: Rectangle, area: Rectangle): boolean {
  const left = Math.max(bounds.x, area.x);
  const right = Math.min(bounds.x + bounds.width, area.x + area.width);
  const top = Math.max(bounds.y, area.y);
  const bottom = Math.min(bounds.y + TITLE_STRIP_HEIGHT, area.y + area.height);
  return right - left >= Math.min(MIN_VISIBLE_TITLE_WIDTH, bounds.width) && bottom > top;
}

/**
 * Reads the saved state. No file yet (a first launch) opens at the default
 * placement silently; an unreadable, corrupt or invalid one opens there too
 * and goes to `report`.
 */
export function readWindowState(file: string, report: (error: Error) => void): WindowState | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") report(asError(error));
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    report(new Error(`${path.basename(file)} is not JSON: ${asError(error).message}`));
    return null;
  }
  const parsed = windowStateSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  report(new Error(`${path.basename(file)} does not hold a window state: ${parsed.error.message}`));
  return null;
}

/** Replaces the saved state atomically, so a crash mid-write keeps the previous one. */
export function writeWindowState(file: string, state: WindowState): void {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify(state));
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

export function windowStateFile(userDataPath: string): string {
  return path.join(userDataPath, WINDOW_STATE_FILE);
}

/** What the tracker needs from a `BrowserWindow`. */
export interface TrackedWindow {
  getNormalBounds: () => Rectangle;
  isMaximized: () => boolean;
  isFullScreen: () => boolean;
  isDestroyed: () => boolean;
  // Method syntax: `BrowserWindow.on` is one overload per event.
  on(event: WindowStateEvent, listener: () => void): unknown;
}

type WindowStateEvent =
  | "resize"
  | "move"
  | "maximize"
  | "unmaximize"
  | "enter-full-screen"
  | "leave-full-screen"
  | "close";

export interface WindowStateTrackerOptions {
  /** The bounds the window opened at; its normal bounds when null. */
  bounds: Rectangle | null;
  background?: string;
  /** A save failed: the file keeps the previous state. */
  onSaveError: (error: Error) => void;
}

export interface WindowStateTracker {
  /** Records the app's background (`#rrggbb`) for the next launch. */
  setBackground: (background: string) => void;
}

/**
 * Saves the window's placement after it moves or resizes (debounced), at once
 * when it is maximized or enters full screen, and before it closes. A failed
 * write keeps the previous state and goes to `onSaveError`: the next launch
 * opens at that state or the default, never blocked.
 */
export function trackWindowState(
  win: TrackedWindow,
  file: string,
  opened: WindowStateTrackerOptions,
): WindowStateTracker {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Full screen reports the screen's bounds as the normal ones on some
  // platforms: keep the last bounds seen outside it.
  let normal = opened.bounds;
  let background = opened.background;
  // A resize after a maximize, a move after a show: most saves repeat the last.
  let written: string | null = null;
  const save = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (win.isDestroyed()) return;
    const fullScreen = win.isFullScreen();
    if (!fullScreen || !normal) normal = roundArea(win.getNormalBounds());
    const state: WindowState = {
      version: 1,
      bounds: normal,
      maximized: win.isMaximized(),
      fullScreen,
      ...(background ? { background } : {}),
    };
    const json = JSON.stringify(state);
    if (json === written) return;
    try {
      writeWindowState(file, state);
      written = json;
    } catch (error) {
      opened.onSaveError(asError(error));
    }
  };
  const saveSoon = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
  };
  win.on("resize", saveSoon);
  win.on("move", saveSoon);
  for (const event of [
    "maximize",
    "unmaximize",
    "enter-full-screen",
    "leave-full-screen",
  ] as const) {
    win.on(event, save);
  }
  win.on("close", save);
  return {
    setBackground(next) {
      if (next === background) return;
      background = next;
      save();
    },
  };
}

export interface WindowStateNotices {
  /**
   * A read or save failed. Every failure reaches the log; the first of each
   * kind also reaches the user, through the renderer.
   */
  report: (failure: WindowStateNotice["failure"], error: Error) => void;
  /** The notices not handed to the renderer yet. */
  drain: () => WindowStateNotice[];
}

/** `announce` tells the renderer to drain: the first notices come before it exists. */
export function createWindowStateNotices(announce: () => void): WindowStateNotices {
  const reported = new Set<WindowStateNotice["failure"]>();
  let pending: WindowStateNotice[] = [];
  return {
    report(failure, error) {
      console.warn(`Could not ${failure} the window's size and position.`, error);
      if (reported.has(failure)) return;
      reported.add(failure);
      pending.push({ failure, message: noticeMessage(error) });
      announce();
    },
    drain() {
      const notices = pending;
      pending = [];
      return notices;
    },
  };
}

/** The user reads the failing call's code; the log keeps the paths and the rest. */
function noticeMessage(error: Error): string {
  const code = errnoCode(error);
  return code ? `${WINDOW_STATE_FILE}: ${code}` : error.message;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function roundArea(area: Rectangle): Rectangle {
  return {
    x: Math.round(area.x),
    y: Math.round(area.y),
    width: Math.max(1, Math.round(area.width)),
    height: Math.max(1, Math.round(area.height)),
  };
}

/**
 * Whether the window manager honors a window's own position. Native Wayland
 * does not (the compositor places windows); X11, XWayland (Cadencr's Linux
 * default, see `linux-ozone-platform.ts`) and macOS do.
 */
export function windowPositionApplies(
  platform: NodeJS.Platform,
  ozonePlatform: string,
  env: NodeJS.ProcessEnv,
): boolean {
  if (platform !== "linux") return true;
  if (ozonePlatform === "wayland") return false;
  return !(ozonePlatform === "auto" && Boolean(env.WAYLAND_DISPLAY));
}
