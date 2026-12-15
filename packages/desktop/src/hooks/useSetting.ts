import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useGetWorkspaceSetting, type SettingValueResponse } from "@/api/generated";
import { getWorkspaceSettingsQueryKey, type SettingEntry } from "@/api/settings";
import { requiresSingleWorkspaceSettingRead } from "@/lib/workspace-setting-keys";
import {
  isSettingSaving,
  subscribeSettingWrites,
  writeSetting,
  type SettingWrite,
  type SettingWriteOptions,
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
 * Keys matching `requiresSingleWorkspaceSettingRead` (`ui_language` and
 * `virtual_skill_config.*`) are excluded so their per-key endpoint semantics
 * (one-time upgrade invitation, strict validation errors) are preserved. Writes
 * (`setting-persistence.ts`) update both caches for bulk-seeded keys and
 * external edits (`settingsInvalidation.ts`) invalidate both, so a fresh bulk
 * snapshot does not need a redundant per-key GET.
 */
function workspaceSettingSeedOptions(
  queryClient: QueryClient,
  key: string,
): WorkspaceSettingSeedOptions {
  if (requiresSingleWorkspaceSettingRead(key)) return {};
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
   * goes out. Conditional requests keep the server's value on a mismatch; with
   * `options.compareAndSwap`, functional updaters retry on mismatch up to
   * `MAX_CAS_ATTEMPTS` times before toasting and resolving false.
   * Resolves false after a failed write (already toasted). Never rejects.
   */
  setValue: (next: SettingWrite, options?: SettingWriteOptions) => Promise<boolean>;
  /** A write to this key is queued or on its way. */
  isSaving: boolean;
}

export interface UseSettingOptions {
  /** Skip reading or subscribing to the setting while false (no network request). Defaults to true. */
  enabled?: boolean;
  /** Override TanStack Query's staleTime (e.g. `Infinity` for WS-invalidated single-read keys). */
  staleTime?: number;
}

export interface Setting extends SettingWriter {
  /** The value the backend confirmed, or null if unset. */
  value: string | null;
  isLoading: boolean;
  /**
   * True once a fetch settled (successfully or not). Unlike `!isLoading`, it is
   * false on the very first render, before the query has started fetching.
   */
  isFetched: boolean;
  /** Error from reading the setting, if the fetch failed. */
  error?: unknown;
}

const noopSubscribe = (): (() => void) => () => {};
const getDisabledSaving = (): boolean => false;

function useSettingWriterState(key: string | null, enabled: boolean): SettingWriter {
  const queryClient = useQueryClient();
  const activeKey = enabled ? key : null;
  const isSaving = useSyncExternalStore(
    activeKey !== null ? subscribeSettingWrites : noopSubscribe,
    activeKey !== null ? () => isSettingSaving(activeKey) : getDisabledSaving,
    activeKey !== null ? () => isSettingSaving(activeKey) : getDisabledSaving,
  );
  const setValue = useCallback(
    (next: SettingWrite, options?: SettingWriteOptions) =>
      activeKey !== null
        ? writeSetting(queryClient, activeKey, next, options)
        : Promise.resolve(false),
    [activeKey, queryClient],
  );
  return useMemo(() => ({ setValue, isSaving }), [setValue, isSaving]);
}

/** Writes one workspace setting through {@link writeSetting}, for callers that read it elsewhere. */
export function useSettingWriter(key: string): SettingWriter {
  return useSettingWriterState(key, true);
}

/**
 * A workspace setting as the backend confirmed it, and its writer. The value
 * changes only once a write is confirmed; a control that must follow a gesture
 * before then uses `useSettingDraft`.
 */
export function useSetting(key: string, options?: UseSettingOptions): Setting {
  const enabled = (options?.enabled ?? true) && key.length > 0;
  const queryClient = useQueryClient();
  const seed = enabled ? workspaceSettingSeedOptions(queryClient, key) : {};
  const staleTime = options?.staleTime ?? seed.staleTime;
  const query = useGetWorkspaceSetting(key, {
    query: {
      ...seed,
      ...(staleTime !== undefined ? { staleTime } : {}),
      enabled,
      subscribed: enabled,
    },
  });
  const { setValue, isSaving } = useSettingWriterState(key, enabled);
  const value = enabled ? (query.data?.value ?? null) : null;
  const isLoading = enabled && query.isLoading;
  // TanStack Query leaves `isFetched` false when a query is satisfied solely
  // by `initialData`; a bulk-seeded setting already settled with the server.
  const isFetched = enabled && (query.isFetched || seed.initialData !== undefined);
  const error = enabled ? (query.error ?? null) : null;
  return useMemo(
    () => ({ value, setValue, isLoading, isFetched, isSaving, error }),
    [value, setValue, isLoading, isFetched, isSaving, error],
  );
}
