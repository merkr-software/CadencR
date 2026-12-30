import path from "node:path";
import { BrowserWindow, screen } from "electron";
import {
  isNotchPreview,
  type NotchGeometry,
  type NotchHotRect,
  type NotchNotification,
  type NotchPrefs,
  type NotchReadyPayload,
  type NotchSnapshot,
} from "../../src/shared/notch";
import { preventAppActivation } from "./mac-window";
import type { NotchPlacement } from "./notch-geometry";
import { rendererLoadTarget, secureWebContents } from "./renderer-window-security";
import { sendToWindow } from "./safe-send";

const WINDOW_WIDTH = 720;
const WINDOW_HEIGHT = 620;
const POINTER_POLL_MS = 50;
const POINTER_IDLE_POLL_MS = 200;
const POINTER_NEAR_PX = 160;
const MAX_PENDING_NOTIFICATIONS = 4;
/** Occlusion flickers while windows and Spaces move; only a lasting cover may freeze the island. */
const COVERED_AFTER_MS = 1000;

/** One island per display, with its own geometry, readiness, and pointer state. */
export class NotchIslandWindow {
  readonly window: BrowserWindow;
  private ready = false;
  private pendingNotifications: NotchNotification[] = [];
  private bounds: Electron.Rectangle;
  private hotRect: NotchHotRect | null = null;
  private hovering = false;
  /** After a click-through collapse, wait for the pointer to leave before re-expanding. */
  private suppressUntilLeave = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private snapshot: NotchSnapshot;
  private prefs: NotchPrefs;
  private locale: string;
  private snoozedUntil: number | null;
  /** False while nobody can look at any screen (locked, asleep…); see `NotchScreenWatch`. */
  private screenWatched: boolean;
  /** macOS reports this window entirely covered, or its display asleep. */
  private covered = false;
  private coverTimer: NodeJS.Timeout | null = null;

  constructor(
    private placement: NotchPlacement,
    state: {
      snapshot: NotchSnapshot;
      prefs: NotchPrefs;
      locale: string;
      snoozedUntil: number | null;
      screenWatched: boolean;
    },
  ) {
    this.snapshot = state.snapshot;
    this.prefs = state.prefs;
    this.locale = state.locale;
    this.snoozedUntil = state.snoozedUntil;
    this.screenWatched = state.screenWatched;
    this.bounds = windowBounds(placement);
    this.window = createWindow(this.bounds);
    this.window.on("closed", () => this.stopTimers());
    // On macOS these two follow the window's occlusion state, not only show() and hide().
    this.window.on("hide", () => this.setCovered(true));
    this.window.on("show", () => this.setCovered(false));
    if (this.screenWatched) this.startPolling();
  }

  updatePlacement(placement: NotchPlacement): void {
    const next = windowBounds(placement);
    if (next.x !== this.bounds.x || next.y !== this.bounds.y) this.collapse();
    this.placement = placement;
    this.bounds = next;
    this.window.setBounds(next);
    if (this.ready) sendToWindow(this.window, "notch:geometry", this.geometry());
  }

  updatePrefs(prefs: NotchPrefs): void {
    this.prefs = prefs;
    if (this.ready) sendToWindow(this.window, "notch:prefs", prefs);
  }

  updateLocale(locale: string): void {
    if (this.locale === locale) return;
    this.locale = locale;
    if (this.ready) sendToWindow(this.window, "notch:locale", locale);
  }

  pushSnapshot(snapshot: NotchSnapshot): void {
    this.snapshot = snapshot;
    if (this.ready) sendToWindow(this.window, "notch:snapshot", snapshot);
  }

  updateScreenWatched(watched: boolean): void {
    this.updateVisible(() => (this.screenWatched = watched));
    // Not while merely covered: were that report wrong, the island would ignore the pointer.
    this.stopPolling();
    if (watched) this.startPolling();
  }

  updateSnooze(until: number | null): void {
    this.snoozedUntil = until;
    if (this.ready) sendToWindow(this.window, "notch:snoozed", until);
    if (until != null) {
      this.pendingNotifications = this.pendingNotifications.filter(isNotchPreview);
      this.collapse();
    }
  }

  pushNotification(notification: NotchNotification): void {
    if (this.ready) {
      sendToWindow(this.window, "notch:notification", notification);
      return;
    }
    this.pendingNotifications = [...this.pendingNotifications, notification].slice(
      -MAX_PENDING_NOTIFICATIONS,
    );
  }

  markReady(): NotchReadyPayload {
    this.ready = true;
    // Each renderer subscribes before calling ready; loading islands queue independently.
    for (const notification of this.pendingNotifications) {
      sendToWindow(this.window, "notch:notification", notification);
    }
    this.pendingNotifications = [];
    return {
      geometry: this.geometry(),
      snapshot: this.snapshot,
      prefs: this.prefs,
      locale: this.locale,
      visible: this.visible,
      snoozedUntil:
        this.snoozedUntil != null && Date.now() < this.snoozedUntil ? this.snoozedUntil : null,
    };
  }

  setHotRect(rect: NotchHotRect): void {
    this.hotRect = rect;
  }

  collapse(): void {
    if (this.window.isDestroyed() || !this.hovering) return;
    this.hovering = false;
    this.suppressUntilLeave = true;
    this.window.setIgnoreMouseEvents(true, { forward: true });
    sendToWindow(this.window, "notch:hover", false);
  }

  destroy(): void {
    this.stopTimers();
    if (!this.window.isDestroyed()) this.window.destroy();
  }

  private get visible(): boolean {
    return this.screenWatched && !this.covered;
  }

  private setCovered(covered: boolean): void {
    if (this.coverTimer) clearTimeout(this.coverTimer);
    this.coverTimer = null;
    if (!covered) return this.updateVisible(() => (this.covered = false));
    this.coverTimer = setTimeout(
      () => this.updateVisible(() => (this.covered = true)),
      COVERED_AFTER_MS,
    );
  }

  /** Let the page hold its loops and countdowns while nobody can see it. */
  private updateVisible(change: () => void): void {
    const before = this.visible;
    change();
    if (this.ready && this.visible !== before) {
      sendToWindow(this.window, "notch:visible", this.visible);
    }
  }

  private geometry(): NotchGeometry {
    return {
      compactWidth: this.placement.compactWidth,
      notchWidth: this.placement.notchWidth,
      notchHeight: this.placement.notchHeight,
      hardware: this.placement.hardware,
      windowWidth: this.bounds.width,
      windowHeight: this.bounds.height,
    };
  }

  private startPolling(): void {
    const tick = (): void => {
      this.pollTimer = setTimeout(tick, this.samplePointer());
    };
    tick();
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private stopTimers(): void {
    this.stopPolling();
    if (this.coverTimer) clearTimeout(this.coverTimer);
    this.coverTimer = null;
  }

  /** Click-through everywhere except this island's live hot rect; sample lazily when far away. */
  private samplePointer(): number {
    const { window: win, bounds, hotRect: rect } = this;
    if (win.isDestroyed() || !this.ready || !rect) return POINTER_IDLE_POLL_MS;
    const point = screen.getCursorScreenPoint();
    const x = point.x - bounds.x;
    const y = point.y - bounds.y;
    const inside =
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.x &&
      x <= rect.x + rect.width &&
      y >= rect.y &&
      y <= rect.y + rect.height;
    const near =
      this.hovering ||
      (x >= rect.x - POINTER_NEAR_PX &&
        x <= rect.x + rect.width + POINTER_NEAR_PX &&
        y <= rect.y + rect.height + POINTER_NEAR_PX);
    const next = near ? POINTER_POLL_MS : POINTER_IDLE_POLL_MS;
    if (this.suppressUntilLeave) {
      if (!inside) this.suppressUntilLeave = false;
      return next;
    }
    if (inside === this.hovering) return next;
    this.hovering = inside;
    win.setIgnoreMouseEvents(!inside, { forward: true });
    sendToWindow(win, "notch:hover", inside);
    return POINTER_POLL_MS;
  }
}

function windowBounds({ display }: NotchPlacement): Electron.Rectangle {
  const { bounds } = display;
  const width = Math.min(WINDOW_WIDTH, bounds.width);
  return {
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: bounds.y,
    width,
    height: Math.min(WINDOW_HEIGHT, bounds.height),
  };
}

function createWindow(bounds: Electron.Rectangle): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    type: "panel",
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    // The app stays inactive while the island is used, so its first click must land.
    acceptFirstMouse: true,
    skipTaskbar: true,
    enableLargerThanScreen: true,
    roundedCorners: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/notch.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    // Only opening a conversation may bring Cadencr forward (see `openFeature`).
    preventAppActivation(win);
  } catch (error) {
    win.destroy();
    throw error;
  }
  // Above the menu bar (24) yet below its drop-down menus (101).
  win.setAlwaysOnTop(true, "status");
  win.setIgnoreMouseEvents(true, { forward: true });
  secureWebContents(win.webContents);
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  void loadNotchPage(win);
  return win;
}

/**
 * A separate dev origin, so no zoom Chromium stored for the app's origin (older
 * builds zoomed the app per origin) ever scales the islands.
 */
export function notchPageUrl(rendererUrl: string): string {
  const url = new URL("notch.html", rendererUrl);
  if (url.hostname === "127.0.0.1") url.hostname = "localhost";
  else if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.toString();
}

function loadNotchPage(win: BrowserWindow): Promise<void> {
  win.webContents.on("did-finish-load", () => win.webContents.setZoomFactor(1));
  const target = rendererLoadTarget();
  if (target.kind === "url") return win.loadURL(notchPageUrl(target.value));
  return win.loadFile(path.join(path.dirname(target.value), "notch.html"));
}
