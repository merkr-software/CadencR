/** Main has a window-state notice waiting: the renderer drains them (`WINDOW_STATE_NOTICES_CHANNEL`). */
export const WINDOW_STATE_NOTICE_CHANNEL = "window:state-notice";
/** The window-state notices not shown yet, handed over once. */
export const WINDOW_STATE_NOTICES_CHANNEL = "window:state-notices";

/**
 * The main window's saved size and position could not be read (it opened at
 * its default) or saved (the next launch opens at the last one kept). Startup
 * never waits on it; the user hears about each kind once
 * (`electron/main/window-state.ts`).
 */
export interface WindowStateNotice {
  failure: "read" | "save";
  message: string;
}
