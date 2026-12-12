import { useLayoutEffect, useRef } from "react";

import { useSetting } from "@/hooks/useSetting";
import { useLayoutFullscreenStore } from "@/stores/layout-fullscreen-store";

/**
 * Workspace setting: whether fullscreen mode survives a switch to another
 * conversation. Unset or `"false"` (the default): the switch leaves it.
 * Mirrors `layout_fullscreen_keep_on_switch` in the service's allowlist.
 */
export const FULLSCREEN_KEEP_ON_SWITCH_SETTING = "layout_fullscreen_keep_on_switch";

/**
 * Ends fullscreen mode when another conversation comes on screen, unless the
 * user keeps it across conversations. A page that shows no conversation
 * (settings, the agents grid) is not a switch: coming back to the same
 * conversation finds it still fullscreen. A phone-width window leaves it
 * too: the mode is desktop-only, and widening again must not bring it back.
 *
 * Layout effects, so the new conversation's first paint already shows its
 * panes and the sidebar instead of one frame of the fullscreen view.
 */
export function useFullscreenConversationScope(
  activeFeatureId: number | null,
  isMobile: boolean,
): void {
  const keep = useSetting(FULLSCREEN_KEEP_ON_SWITCH_SETTING).value === "true";
  const lastFeatureIdRef = useRef(activeFeatureId);

  useLayoutEffect(() => {
    if (isMobile) useLayoutFullscreenStore.getState().exit();
  }, [isMobile]);

  useLayoutEffect(() => {
    if (activeFeatureId === null) return;
    const previous = lastFeatureIdRef.current;
    lastFeatureIdRef.current = activeFeatureId;
    if (previous !== null && previous !== activeFeatureId && !keep) {
      useLayoutFullscreenStore.getState().exit();
    }
  }, [activeFeatureId, keep]);
}
