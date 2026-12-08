import { z } from "zod";
import { WINDOW_BACKGROUND_PATTERN } from "../../src/shared/first-frame";

/** How long after launch the splash appears: a fast start opens straight on the app. */
export const SPLASH_DELAY_MS = 1_500;
/**
 * How long after the service is up the main window shows anyway when its
 * renderer never reports a first frame (a crash, a script that failed to load).
 */
export const REVEAL_FALLBACK_MS = 4_000;
const backgroundSchema = z.string().regex(WINDOW_BACKGROUND_PATTERN).nullable();

/** What the reveal needs from a `MainWindow` (`main-window.ts`). */
export interface RevealableWindow {
  win: { webContents: { id: number } };
  reveal: (background: string | null) => void;
  isRevealed: () => boolean;
}

export interface StartupReveal<T extends RevealableWindow> {
  /** A new main window, hidden until its renderer's first frame. */
  track: (main: T) => void;
  /** `main` closed: it is no longer the window to show, nor the one shown. */
  forget: (main: T) => void;
  /** The service is up: a renderer that stays silent is shown after the fallback delay. */
  runtimeReady: () => void;
  /** The renderer of `sender` painted its first useful frame on `background`. */
  firstFrame: (sender: { id: number }, background: unknown) => void;
  /** The main window once it is on screen; null while it starts hidden. */
  shown: () => T | null;
}

interface StartupRevealOptions {
  /** Runs after each reveal: the splash hands over to the main window. */
  onRevealed: () => void;
  fallbackMs?: number;
}

/**
 * The main window opens hidden, beside the service, and shows once the app has
 * painted, so the first thing on screen is the app itself rather than an empty
 * window. The splash covers a slow start (`SPLASH_DELAY_MS`).
 */
export function createStartupReveal<T extends RevealableWindow>({
  onRevealed,
  fallbackMs = REVEAL_FALLBACK_MS,
}: StartupRevealOptions): StartupReveal<T> {
  let current: T | null = null;
  let runtimeUp = false;
  let fallback: ReturnType<typeof setTimeout> | null = null;

  const clearFallback = (): void => {
    if (fallback) clearTimeout(fallback);
    fallback = null;
  };
  const reveal = (main: T, background: string | null): void => {
    if (main !== current) return;
    clearFallback();
    if (main.isRevealed()) return;
    main.reveal(background);
    // A window destroyed meanwhile stays hidden: the splash stays too.
    if (main.isRevealed()) onRevealed();
  };
  const armFallback = (): void => {
    clearFallback();
    const main = current;
    if (!main || !runtimeUp || main.isRevealed()) return;
    fallback = setTimeout(() => {
      console.warn(`The app did not report its first frame within ${fallbackMs} ms; showing it.`);
      reveal(main, null);
    }, fallbackMs);
  };

  return {
    track(main) {
      current = main;
      armFallback();
    },
    forget(main) {
      if (main !== current) return;
      current = null;
      clearFallback();
    },
    runtimeReady() {
      runtimeUp = true;
      armFallback();
    },
    firstFrame(sender, rawBackground) {
      const main = current;
      if (!main || sender.id !== main.win.webContents.id) return;
      const background = backgroundSchema.safeParse(rawBackground);
      reveal(main, background.success ? background.data : null);
    },
    shown: () => (current?.isRevealed() ? current : null),
  };
}

/** The splash delay left at this point of the launch (`uptime` in seconds). */
export function splashDelayMs(uptimeSeconds: number): number {
  return Math.max(0, SPLASH_DELAY_MS - Math.round(uptimeSeconds * 1000));
}
