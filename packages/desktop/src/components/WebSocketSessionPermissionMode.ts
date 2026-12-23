import { useCallback } from "react";
import type { RuntimeProviderModeOption } from "@/api/agentRuntime";
import { nextProviderMode } from "@/lib/provider-modes";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { PermissionMode } from "@/types/permission-mode";
import { trackFeature } from "@/lib/feature-usage";

/** The user picked `mode`: the store also changes it on its own, uncounted. */
function changePermissionMode(sessionId: string, mode: PermissionMode): void {
  const store = useWsSessionStore.getState();
  const session = store.sessions[sessionId];
  if (!session || session.permissionMode === mode) return;
  trackFeature("permission_mode_change");
  store.setPermissionMode(sessionId, mode);
}

/**
 * Returns a handler that advances the session's permission mode through the
 * cycle of provider-specific modes plus the user's opt-in modes. Read from the
 * store inside the callback so we don't subscribe the consumer to every
 * session mutation.
 */
export function usePermissionModeToggle(
  sessionId: string,
  activeProviderId: string,
  enabledOptInModes: PermissionMode[],
  providerModes: readonly RuntimeProviderModeOption[] | undefined,
): () => void {
  return useCallback((): void => {
    const session = useWsSessionStore.getState().sessions[sessionId];
    if (!session) return;
    const next = nextProviderMode(
      activeProviderId,
      session.permissionMode,
      enabledOptInModes,
      providerModes,
    );
    changePermissionMode(sessionId, next);
  }, [activeProviderId, enabledOptInModes, providerModes, sessionId]);
}

/** Returns a handler that sets the session's permission mode directly. */
export function usePermissionModeSet(sessionId: string): (mode: PermissionMode) => void {
  return useCallback(
    (mode: PermissionMode): void => {
      changePermissionMode(sessionId, mode);
    },
    [sessionId],
  );
}
