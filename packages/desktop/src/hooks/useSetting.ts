import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useGetWorkspaceSetting, type SettingValueResponse } from "@/api/generated";
import { getWorkspaceSettingsQueryKey, type SettingEntry } from "@/api/settings";
import { LANGUAGE_SETTING } from "@/lib/i18n/languages";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  fetchWorkspaceSetting,
  isSettingSaving,
  subscribeSettingWrites,
  writeSetting,
  type SettingWrite,
} from "./setting-persistence";

interface WorkspaceSettingSeedOptions {
  initialData?: SettingValueResponse;
  initialDataUpdatedAt?: number;
  staleTime?: number;
}

/**
 * Seeds a per-key workspace setting query from the already-fetched bulk list
 * (`useGetWorkspaceSettings`) when that cache entry is settled and fresh.
 *
 * `ui_language` is excluded because its single-key endpoint also resolves the
 * one-time upgrade invitation on the backend. Writes (`setting-persistence.ts`)
 * update both caches and external edits (`settingsInvalidation.ts`) invalidate
 * both, so a fresh bulk snapshot does not need a redundant per-key GET.
 */
function workspaceSettingSeedOptions(
  queryClient: QueryClient,
  key: string,
): WorkspaceSettingSeedOptions {
  if (key === LANGUAGE_SETTING) return {};
  const bulk = queryClient.getQueryState<SettingEntry[]>(getWorkspaceSettingsQueryKey());
  if (bulk?.status !== "success" || !Array.isArray(bulk.data) || bulk.isInvalidated) {
    return {};
  }
  const entry = bulk.data.find((item) => item.key === key);
  return {
    initialData: { value: entry?.value ?? null },
    initialDataUpdatedAt: bulk.dataUpdatedAt,
    staleTime: Infinity,
  };
}

export interface SettingWriter {
  /**
   * Persists a value, or one computed from the confirmed value when the write
   * goes out. Conditional requests keep the server's value on a mismatch.
   * Resolves false after a failed write (already toasted). Never rejects.
   */
  setValue: (next: SettingWrite) => Promise<boolean>;
  /** A write to this key is queued or on its way. */
  isSaving: boolean;
}

export interface Setting extends SettingWriter {
  /** The value the backend confirmed, or null if unset. */
  value: string | null;
  /** A failed read, distinct from a successfully loaded unset value. */
  error: string | null;
  isLoading: boolean;
  /**
   * True once a fetch settled (successfully or not). Unlike `!isLoading`, it is
   * false on the very first render, before the query has started fetching.
   */
  isFetched: boolean;
}

/** Writes one workspace setting through {@link writeSetting}, for callers that read it elsewhere. */
export function useSettingWriter(key: string): SettingWriter {
  const queryClient = useQueryClient();
  const isSaving = useSyncExternalStore(
    subscribeSettingWrites,
    () => isSettingSaving(key),
    () => isSettingSaving(key),
  );
  const setValue = useCallback(
    (next: SettingWrite) => writeSetting(queryClient, key, next),
    [key, queryClient],
  );
  return useMemo(() => ({ setValue, isSaving }), [setValue, isSaving]);
}

/**
 * A workspace setting as the backend confirmed it, and its writer. The value
 * changes only once a write is confirmed; a control that must follow a gesture
 * before then uses `useSettingDraft`.
 */
export function useSetting(key: string): Setting {
  const queryClient = useQueryClient();
  const seed = workspaceSettingSeedOptions(queryClient, key);
  const query = useGetWorkspaceSetting(key, {
    query: { ...seed, queryFn: ({ signal }) => fetchWorkspaceSetting(key, signal) },
  });
  const { setValue, isSaving } = useSettingWriter(key);
  const value = query.data?.value ?? null;
  const error =
    query.error === null ? null : apiErrorMessage(query.error, "Could not load setting");
  const isLoading = query.isLoading;
  // TanStack Query leaves `isFetched` false when a query is satisfied solely
  // by `initialData`; a bulk-seeded setting already settled with the server.
  const isFetched = query.isFetched || seed.initialData !== undefined;
  return useMemo(
    () => ({ value, error, setValue, isLoading, isFetched, isSaving }),
    [value, error, setValue, isLoading, isFetched, isSaving],
  );
}
