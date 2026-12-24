import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { useSetting } from "@/hooks/useSetting";
import {
  parseSidebarLimits,
  SIDEBAR_LIMITS_SETTING,
  withSidebarLimit,
} from "@/lib/quota/quota-sidebar";

export interface SidebarLimitChoice {
  /** The window the user chose for this provider; null for its lowest. */
  chosen: string | null;
  /** Until the choice is read, no figure can be said to be the right one. */
  isLoading: boolean;
  /** Why the latest read failed. Changes have to wait: they start from the stored choices. */
  error: unknown;
  isSaving: boolean;
  /** Resolves false after a failed write, already toasted. */
  choose: (windowId: string | null) => Promise<boolean>;
}

/** The limit that stands for a provider in the sidebar, for all its profiles. */
export function useSidebarLimit(provider: string): SidebarLimitChoice {
  const client = useQueryClient();
  const { value, error, isSaving, setValue } = useSetting(SIDEBAR_LIMITS_SETTING);
  // `value` is null both when unset and when never read.
  const isRead =
    client.getQueryData(getGetWorkspaceSettingQueryKey(SIDEBAR_LIMITS_SETTING)) != null;
  const limits = useMemo(() => parseSidebarLimits(value), [value]);
  const choose = useCallback(
    (windowId: string | null) =>
      setValue(
        (current) => {
          if (current === undefined) return null;
          const stored = parseSidebarLimits(current);
          if ((stored[provider] ?? null) === windowId) return null;
          return JSON.stringify(withSidebarLimit(stored, provider, windowId));
        },
        { compareAndSwap: true },
      ),
    [provider, setValue],
  );
  return {
    chosen: limits[provider] ?? null,
    isLoading: !isRead && error == null,
    error,
    isSaving,
    choose,
  };
}
