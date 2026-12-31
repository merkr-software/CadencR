import { requestTabChange } from "@/components/editor/editor-leave";
import { useCallback } from "react";

import { useBrowserShortcutRelay } from "@/hooks/useBrowserShortcutRelay";
import { useShortcut } from "@/hooks/useShortcut";
import { type BrowserShortcut } from "@/lib/desktop-bridge";
import type { PaneShortcut } from "@/shared/browser-types";
import { activateFeatureTab } from "@/stores/feature-layout-store";
import { noteUserLayoutChange } from "@/lib/auto-layout/auto-layout-controller";
import type { BuiltinTabKind } from "@/stores/feature-layout-schema";
import type { FeatureTabActivationHandlers } from "@/components/feature-layout/types";
import { releaseFocusOutsideTab } from "@/components/feature-layout/tab-focus-preservation";
import { trackPane } from "@/lib/feature-usage";

type FeatureLayoutHotkeysOptions = FeatureTabActivationHandlers & { enabled?: boolean };

// Pane chords relayed from a focused browser guest page → the tab they select.
// A native WebContentsView swallows keydown before the renderer sees it, so
// ⌘⇧A/H/T/G/E/B are forwarded from the main process (see `browser-tab-events.ts`).
const PANE_BY_SHORTCUT: Partial<Record<BrowserShortcut, BuiltinTabKind>> = {
  "pane-agent": "agent",
  "pane-home": "home",
  "pane-terminal": "terminal",
  "pane-git": "git",
  "pane-editor": "editor",
  "pane-browser": "browser",
} satisfies Record<PaneShortcut, BuiltinTabKind>;

/**
 * Preserves the existing Mod+Shift+A/H/T/G/E shortcuts. Each hotkey:
 *   1. Locates the pane currently hosting the requested tab.
 *   2. Sets that pane's active tab.
 *   3. Records the pane as `focusedPaneId` so the renderer can give it focus.
 *   4. Releases DOM focus stranded in another visible split pane.
 *
 * If the tab isn't placed yet (shouldn't happen — every tab is always in
 * exactly one pane), the hotkey is a no-op rather than crashing.
 */
export function useFeatureLayoutHotkeys(
  featureId: number,
  options: FeatureLayoutHotkeysOptions = {},
): void {
  const { onTerminalActivate, onEditorActivate, enabled = true } = options;

  const activate = useCallback(
    (tab: BuiltinTabKind) => {
      requestTabChange(featureId, tab, () => {
        if (!activateFeatureTab(featureId, tab)) return;
        trackPane(featureId, tab);
        noteUserLayoutChange(featureId);
        if (tab === "terminal") onTerminalActivate?.();
        if (tab === "editor") onEditorActivate?.();
        // Runs after the handlers' own next-frame focus, so it only clears focus
        // still stranded in another split pane.
        requestAnimationFrame(() => releaseFocusOutsideTab(tab));
      });
    },
    [featureId, onTerminalActivate, onEditorActivate],
  );

  useShortcut(
    "pane-agent",
    (e) => {
      e.preventDefault();
      activate("agent");
    },
    { enabled },
  );
  useShortcut(
    "pane-home",
    (e) => {
      e.preventDefault();
      activate("home");
    },
    { enabled },
  );
  useShortcut(
    "pane-terminal",
    (e) => {
      e.preventDefault();
      activate("terminal");
    },
    { enabled },
  );
  useShortcut(
    "pane-git",
    (e) => {
      e.preventDefault();
      activate("git");
    },
    { enabled },
  );
  useShortcut(
    "pane-editor",
    (e) => {
      e.preventDefault();
      activate("editor");
    },
    { enabled },
  );
  useShortcut(
    "pane-browser",
    (e) => {
      e.preventDefault();
      activate("browser");
    },
    { enabled },
  );

  // Relay path: when a browser guest page holds keyboard focus the renderer's
  // window never sees ⌘⇧A/H/T/G/E/B, so the main process forwards them. Only the
  // active feature (hotkeys enabled) reacts, since the relay carries no scope.
  useBrowserShortcutRelay(
    (shortcut: BrowserShortcut) => {
      const tab = PANE_BY_SHORTCUT[shortcut];
      if (tab) activate(tab);
    },
    { enabled },
  );
}
