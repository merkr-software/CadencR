import path from "node:path";
import { app, BrowserWindow, nativeTheme, screen } from "electron";
import { windowIconOption } from "./app-icon";
import {
  readWindowState,
  trackWindowState,
  windowPlacement,
  windowPositionApplies,
  windowStateFile,
  type WindowStateNotices,
} from "./window-state";

// The default theme's backgrounds, for a first launch with nothing saved
// (`src/theme-cadencr.css`). The window stays hidden until the app has painted,
// so this only shows where a resize uncovers the window before it repaints.
const DEFAULT_BACKGROUND = { dark: "#131416", light: "#fafafb" } as const;

export interface MainWindow {
  win: BrowserWindow;
  /**
   * Shows the window the first time, as it was left (maximized, full screen),
   * on `background` (`#rrggbb`, the app's own) when given. Later calls do nothing.
   */
  reveal: (background: string | null) => void;
  isRevealed: () => boolean;
}

/**
 * The main window, hidden, where the user left it (`window-state.ts`). It is
 * not wired to the app yet: `index.ts` adds its listeners and loads it, and
 * `startup-reveal.ts` shows it once the app has painted. A saved place it
 * cannot read or save goes to `notices`, never in the way.
 */
export function createMainBrowserWindow(notices: WindowStateNotices): MainWindow {
  const stateFile = windowStateFile(app.getPath("userData"));
  const state = readWindowState(stateFile, (error) => notices.report("read", error));
  const placement = windowPlacement(
    state,
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
    windowPositionApplies(
      process.platform,
      app.commandLine.getSwitchValue("ozone-platform"),
      process.env,
    ),
  );
  const background =
    state?.background ?? DEFAULT_BACKGROUND[nativeTheme.shouldUseDarkColors ? "dark" : "light"];
  const win = new BrowserWindow({
    width: placement.width,
    height: placement.height,
    ...(placement.x !== undefined && placement.y !== undefined
      ? { x: placement.x, y: placement.y }
      : {}),
    show: false,
    backgroundColor: background,
    ...(process.platform === "linux"
      ? { frame: false }
      : { titleBarStyle: "hiddenInset" as const }),
    ...windowIconOption({
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
    }),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const openedBounds = win.getNormalBounds();
  let revealed = false;
  return {
    win,
    reveal(appBackground) {
      if (revealed || win.isDestroyed()) return;
      revealed = true;
      if (appBackground) win.setBackgroundColor(appBackground);
      // `maximize()` shows the window too, already at its final size.
      if (placement.maximized) win.maximize();
      win.show();
      if (placement.fullScreen) win.setFullScreen(true);
      // Saved from here only: a window closed while still hidden is neither
      // maximized nor full screen yet, and keeps the state it opened with.
      const tracker = trackWindowState(win, stateFile, {
        bounds: openedBounds,
        background: state?.background,
        onSaveError: (error) => notices.report("save", error),
      });
      if (appBackground) tracker.setBackground(appBackground);
    },
    isRevealed: () => revealed,
  };
}
