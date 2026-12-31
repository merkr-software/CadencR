import { useEffect, useRef } from "react";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { toastsOwnKeyEvent } from "@/lib/shortcuts/dom-targets";
import { compileHotkeyMatcher } from "@/lib/shortcuts/match";
import { isRecordingShortcut } from "@/lib/shortcuts/recording";
import { shellOwnsKeyEvent } from "@/lib/shortcuts/shell-keys";

interface GlobalShortcutOptions {
  /** When false, the listener is not attached. Default: true. */
  enabled?: boolean;
}

/**
 * Capture-phase keydown listener that fires before CodeMirror, xterm.js,
 * or any other embedded component can swallow the event.
 *
 * Use this instead of TanStack's React hook when the shortcut must work
 * before CodeMirror, xterm.js, or another embedded surface can stop
 * propagation. Matching still goes through `@tanstack/hotkeys`, so layout
 * behavior stays consistent with normal shortcuts.
 *
 * Accepts a single combo or an array of combos — pass multiple when one
 * action needs to fire on layout-specific alternatives (e.g. `Mod+/` on
 * QWERTY plus `Mod+?` on AZERTY).
 */
export function useGlobalShortcut(
  shortcut: string | readonly string[],
  callback: (e: KeyboardEvent) => void,
  options?: GlobalShortcutOptions,
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  const enabledRef = useRef(true);
  enabledRef.current = options?.enabled ?? true;
  // A workspace kept mounted but hidden (see `WorkspacePool`) handles no key.
  const activity = useWorkspaceActivity();

  const shortcutKey = Array.isArray(shortcut) ? shortcut.join("|") : (shortcut as string);

  useEffect(() => {
    const matches = compileHotkeyMatcher(shortcut);
    const handler = (e: KeyboardEvent) => {
      if (!enabledRef.current || !activity.isActive() || isRecordingShortcut()) return;
      if (shellOwnsKeyEvent(e) || toastsOwnKeyEvent(e)) return;
      if (matches(e)) callbackRef.current(e);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
    // shortcutKey is a stable join of the combo list, so the effect re-runs
    // only when the registered combos actually change.
  }, [activity, shortcutKey]);
}
