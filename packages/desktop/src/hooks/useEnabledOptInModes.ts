import { useCallback, useMemo } from "react";
import { queryClient } from "@/lib/queryClient";
import { PROVIDER_IDS } from "@/lib/providers";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import type { PermissionMode } from "@/types/permission-mode";
import { readConfirmedSetting } from "./setting-persistence";
import { useSetting, type UseSettingOptions } from "./useSetting";

const NO_OPT_IN_MODES: PermissionMode[] = [];
const BYPASS_PERMISSION_MODES: PermissionMode[] = ["bypassPermissions"];

/** The opt-in modes a provider offers when the Claude bypass setting is on (or off). */
export function modesForProvider(
  providerId: string,
  claudeBypassEnabled: boolean,
): PermissionMode[] {
  if (providerId === PROVIDER_IDS.CLAUDE_CODE && claudeBypassEnabled) {
    return BYPASS_PERMISSION_MODES;
  }
  return NO_OPT_IN_MODES;
}

export function useEnabledOptInModes(activeProviderId: string): PermissionMode[] {
  return useEnabledOptInModesState().forProvider(activeProviderId);
}

/**
 * Non-React reader: pull the latest opt-in modes for a provider from the
 * React Query cache. Used by code paths (e.g. WebSocket envelope handler)
 * that need the value outside the render flow. Returns `[]` when the
 * cache hasn't seeded yet — same default behaviour as the hooks above.
 */
export function getEnabledOptInModesFromCache(providerId: string): PermissionMode[] {
  const value = readConfirmedSetting(queryClient, CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY);
  return modesForProvider(providerId, value === "true");
}

export function useEnabledOptInModesState(options?: UseSettingOptions): {
  forProvider: (providerId: string) => PermissionMode[];
  isLoading: boolean;
} {
  const claudeBypassSetting = useSetting(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY, options);
  const claudeBypassEnabled = claudeBypassSetting.value === "true";

  const forProvider = useCallback(
    (providerId: string): PermissionMode[] => modesForProvider(providerId, claudeBypassEnabled),
    [claudeBypassEnabled],
  );

  return useMemo(
    () => ({ forProvider, isLoading: claudeBypassSetting.isLoading }),
    [claudeBypassSetting.isLoading, forProvider],
  );
}
