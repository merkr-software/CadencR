/**
 * App zoom levels in percent, independent of what they scale or where they are
 * stored, so a zoom per workspace tab can share them with its own storage and
 * apply step. (Browser guest tabs keep Chromium's own zoom steps.) The Electron
 * main process reads the desktop level with these too.
 */
const ZOOM_DEFAULT = 100;
const ZOOM_MIN = 50;
const ZOOM_MAX = 200;
const ZOOM_STEP = 10;

/** The workspace setting that holds the desktop app zoom (see hooks/useZoom.ts). */
export const DESKTOP_ZOOM_SETTING = "zoom_global";

/**
 * Electron IPC for the app zoom (see electron/main/app-zoom.ts). The preload
 * blocks on `current` at document start, so both ends share these names.
 */
export const APP_ZOOM_CHANNELS = {
  current: "webview:current-zoom",
  set: "webview:set-zoom",
} as const;

export type ZoomStep = "in" | "out" | "reset";

export function clampZoom(level: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level));
}

export function stepZoom(level: number, step: ZoomStep): number {
  if (step === "reset") return ZOOM_DEFAULT;
  return clampZoom(level + (step === "in" ? ZOOM_STEP : -ZOOM_STEP));
}

/**
 * The level a stored value stands for. The backend stores any number, so an
 * unset, empty or non-numeric value means the default and an out-of-range one is
 * clamped rather than rejected by the native zoom.
 */
export function parseZoomLevel(value: string | null): number {
  const level = value === null || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(level) ? clampZoom(level) : ZOOM_DEFAULT;
}

/** The native zoom factor for a level: 120% is 1.2. */
export function zoomFactor(level: number): number {
  return level / 100;
}

/** The factors a level can stand for, which main accepts from the renderer. */
export const ZOOM_FACTOR_MIN = zoomFactor(ZOOM_MIN);
export const ZOOM_FACTOR_MAX = zoomFactor(ZOOM_MAX);
