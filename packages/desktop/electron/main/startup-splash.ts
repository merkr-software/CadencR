import type { BrowserWindow } from "electron";
import type { SplashHandle } from "./splash";
import type { SplashPhase } from "./splash-copy";
import type { StartupRecoveryState } from "./startup-recovery";
import type { StartupRecoveryActionRequest } from "./startup-recovery-actions";

export interface StartupSplash {
  /** Opens the splash after `delayMs`, unless the app is on screen first. */
  schedule: (delayMs: number) => void;
  /** The service's latest startup phase: shown now, or when the splash opens. */
  setPhase: (phase: SplashPhase, detail?: string) => void;
  /**
   * Shows a failed startup at once. False when no splash was due (the failure
   * came before `schedule`, or after the app showed or the user closed it).
   */
  showError: (recovery: StartupRecoveryState) => boolean;
  /** The app is on screen: the splash goes, or never opens. */
  close: () => void;
  /** The splash window while it is on screen. */
  visibleWindow: () => BrowserWindow | null;
}

interface StartupSplashOptions {
  open: () => SplashHandle;
  /** The user closed the splash: they want out. */
  quit: () => void;
  /** False once the app is exiting: no splash opens then. */
  mayOpen: () => boolean;
  runRecoveryAction: (request: StartupRecoveryActionRequest) => Promise<void>;
}

/**
 * The startup splash, created only when it shows: past `schedule`'s delay
 * (a slow start) or on a failed one. A fast start opens straight on the app
 * and never builds the splash window.
 */
export function createStartupSplash({
  open,
  quit,
  mayOpen,
  runRecoveryAction,
}: StartupSplashOptions): StartupSplash {
  let splash: SplashHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let due = false;
  // The app showed: nothing opens the splash again.
  let done = false;
  let status: { phase: SplashPhase; detail?: string } = { phase: "starting" };
  let recovery: StartupRecoveryState | null = null;

  const cancelTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const openNow = (): SplashHandle | null => {
    cancelTimer();
    if (splash || !due || !mayOpen()) return splash;
    const handle = open();
    handle.setPhase(status.phase, status.detail);
    // Cmd+W (or any user-driven close on the splash) means "I want out": the
    // main window is still hidden, so the regular close-confirm flow can't
    // run. Quit now and let `before-quit` clean up the sidecar.
    handle.onUserClose(() => {
      splash = null;
      due = false;
      quit();
    });
    handle.onAction((action) => {
      void runRecoveryAction({ action, recovery, splash, quit });
    });
    splash = handle;
    return handle;
  };

  return {
    schedule(delayMs) {
      if (done) return;
      due = true;
      cancelTimer();
      timer = setTimeout(openNow, delayMs);
    },
    setPhase(phase, detail) {
      status = { phase, detail };
      splash?.setPhase(phase, detail);
    },
    showError(next) {
      recovery = next;
      const handle = openNow();
      handle?.setError(next.title, next.detail, next.actions);
      return handle !== null;
    },
    close() {
      done = true;
      due = false;
      cancelTimer();
      splash?.close();
      splash = null;
    },
    visibleWindow: () => (splash?.window.isVisible() ? splash.window : null),
  };
}
