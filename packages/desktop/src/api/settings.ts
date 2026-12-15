import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { requiresSingleWorkspaceSettingRead } from "@/lib/workspace-setting-keys";
import { customInstance, parseWorkspaceSingleSettingUrl } from "./client";

export interface SettingEntry {
  key: string;
  value?: string | null;
}

export function getWorkspaceSettingsQueryKey() {
  return ["workspace", "settings"] as const;
}

/**
 * Propagates a fresh bulk `/api/workspace/settings` response into any already-
 * cached per-key queries (e.g. entries hydrated from localStorage and marked
 * invalidated at boot) so opening a view later doesn't fire redundant per-key
 * revalidation GETs for keys the bulk read already refreshed. Keys requiring
 * single-key reads (`requiresSingleWorkspaceSettingRead`) are skipped.
 */
function syncCachedSingleSettings(
  queryClient: QueryClient,
  entries: readonly SettingEntry[],
  startedAt: number,
): void {
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value ?? null]));
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" &&
      parseWorkspaceSingleSettingUrl(query.queryKey[0]) !== null,
  });
  for (const query of queries) {
    const head = query.queryKey[0];
    if (typeof head !== "string") continue;
    const key = parseWorkspaceSingleSettingUrl(head);
    if (!key || requiresSingleWorkspaceSettingRead(key)) continue;
    // Never overwrite a value confirmed at or after this bulk fetch began.
    if (query.state.dataUpdatedAt >= startedAt && !query.state.isInvalidated) continue;
    queryClient.setQueryData(query.queryKey, { value: byKey.get(key) ?? null });
  }
}

export function useGetWorkspaceSettings() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: getWorkspaceSettingsQueryKey(),
    queryFn: async ({ signal }) => {
      const startedAt = Date.now();
      const entries = await customInstance<SettingEntry[]>({
        method: "GET",
        url: "/api/workspace/settings",
        signal,
      });
      if (!signal.aborted && Array.isArray(entries)) {
        syncCachedSingleSettings(queryClient, entries, startedAt);
      }
      return entries;
    },
  });
}

export function settingsArrayToMap(settings: SettingEntry[] | undefined): Record<string, string> {
  // Tolerate a not-yet-resolved / unexpected query shape (data is only an array
  // once the request settles) instead of throwing during render.
  if (!Array.isArray(settings)) return {};
  return Object.fromEntries(settings.map((entry) => [entry.key, entry.value ?? ""]));
}
