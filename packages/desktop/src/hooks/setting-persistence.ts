import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getGetWorkspaceSettingQueryKey,
  setWorkspaceSetting,
  type SetSettingRequest,
  type SettingValueResponse,
} from "@/api/generated";
import { getWorkspaceSettingsQueryKey, type SettingEntry } from "@/api/settings";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { requiresSingleWorkspaceSettingRead } from "@/lib/workspace-setting-keys";

/**
 * Computes the value to write from the setting's confirmed value at the moment
 * the write goes out (undefined while it has never loaded or errored). Returning
 * null writes nothing.
 */
export type SettingUpdate = (confirmed: string | null | undefined) => string | null;
export type SettingWrite = string | SettingUpdate | SetSettingRequest;

export interface SettingWriteOptions {
  /**
   * When `next` is an updater function, send `expected_value` (including `null`
   * when creating an unset key) and retry against the server's confirmed value
   * if another client modified the key first.
   */
  compareAndSwap?: boolean;
}

const MAX_CAS_ATTEMPTS = 4;

// Writes to one key go out one at a time, so the backend and the cache see them
// in the order they were made. Per QueryClient, without retaining any.
const queues = new WeakMap<QueryClient, Map<string, Promise<boolean>>>();
const inFlight = new Map<string, number>();
const listeners = new Set<() => void>();

/**
 * The single write path for workspace settings. The cache only moves to the
 * value the backend answered with (no optimistic updates); a failure toasts,
 * leaves the confirmed value in place and re-reads it, in case the write landed
 * before the failure. Conditional writes return the confirmed value to the
 * cache on a mismatch; with `compareAndSwap`, functional updaters retry up to
 * `MAX_CAS_ATTEMPTS` times and toast + resolve false if conflicts persist.
 * Resolves false on request or conflict failure. Never rejects.
 */
export function writeSetting(
  queryClient: QueryClient,
  key: string,
  next: SettingWrite,
  options?: SettingWriteOptions,
): Promise<boolean> {
  let queue = queues.get(queryClient);
  if (!queue) {
    queue = new Map();
    queues.set(queryClient, queue);
  }
  const previous = queue.get(key) ?? Promise.resolve(true);
  changeInFlight(key, 1);
  const task = previous
    .then(() => sendSetting(queryClient, key, next, options))
    .finally(() => changeInFlight(key, -1));
  queue.set(key, task);
  void task.then(() => {
    if (queue.get(key) === task) queue.delete(key);
  });
  return task;
}

async function publishConfirmedSetting(
  queryClient: QueryClient,
  key: string,
  value: string | null,
): Promise<void> {
  // A read started before this write can still return the old value. Discard
  // it before publishing the confirmed value to the open settings UI.
  const single = { queryKey: getGetWorkspaceSettingQueryKey(key), exact: true };
  if (requiresSingleWorkspaceSettingRead(key)) {
    await queryClient.cancelQueries(single);
    seedConfirmedSetting(queryClient, key, value);
    return;
  }
  const bulk = { queryKey: getWorkspaceSettingsQueryKey(), exact: true };
  const bulkWasFetching = queryClient.isFetching(bulk) > 0;
  await Promise.all([
    queryClient.cancelQueries(single),
    bulkWasFetching ? queryClient.cancelQueries(bulk) : undefined,
  ]);
  seedConfirmedSetting(queryClient, key, value);
  if (bulkWasFetching) void queryClient.invalidateQueries(bulk);
}

async function sendSetting(
  queryClient: QueryClient,
  key: string,
  next: SettingWrite,
  options?: SettingWriteOptions,
): Promise<boolean> {
  try {
    const useCas = Boolean(options?.compareAndSwap && typeof next === "function");
    const maxAttempts = useCas ? MAX_CAS_ATTEMPTS : 1;
    let confirmed = readConfirmedSetting(queryClient, key);
    let lastServerValue: string | null | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let request: SetSettingRequest;
      let conditional = false;
      if (typeof next === "function") {
        const value = next(confirmed);
        if (value === null) {
          if (lastServerValue !== undefined) {
            await publishConfirmedSetting(queryClient, key, lastServerValue);
          }
          return true;
        }
        conditional = useCas && confirmed !== undefined;
        request = conditional ? { value, expected_value: confirmed } : { value };
      } else {
        request = typeof next === "string" ? { value: next } : next;
      }
      const saved = await setWorkspaceSetting(key, request);
      const serverValue = saved.value ?? null;
      lastServerValue = serverValue;
      if (!conditional || serverValue === request.value) {
        await publishConfirmedSetting(queryClient, key, serverValue);
        return true;
      }
      // Another client changed this key first; recompute the patch on top of it.
      confirmed = serverValue;
    }
    if (lastServerValue !== undefined) {
      await publishConfirmedSetting(queryClient, key, lastServerValue);
    }
    throw new Error(
      translateUi("settings.save.conflict", "Concurrent update conflict; please try again."),
    );
  } catch (error: unknown) {
    toast.error(
      translateUi("settings.save.error", 'Could not save setting "{{setting}}": {{reason}}', {
        setting: key,
        reason: apiErrorMessage(error, translateUi("errors.unknown", "Unknown error")),
      }),
    );
    // Not awaited: callers fall back to the confirmed value at once; a failed
    // refetch leaves that value in place and shows on the query itself. Also
    // invalidate the bulk cache for bulk-seeded keys in case the write landed
    // before the failure.
    void queryClient.invalidateQueries({ queryKey: getGetWorkspaceSettingQueryKey(key) });
    if (!requiresSingleWorkspaceSettingRead(key)) {
      void queryClient.invalidateQueries({ queryKey: getWorkspaceSettingsQueryKey() });
    }
    return false;
  }
}

/**
 * The value the backend last confirmed for `key`. Returns `undefined` when the
 * per-key query is in an error state (e.g. corrupt value on disk) or has not
 * loaded yet, and skips the bulk fallback for keys requiring single-key reads.
 */
export function readConfirmedSetting(
  queryClient: QueryClient,
  key: string,
): string | null | undefined {
  const single = queryClient.getQueryState<SettingValueResponse>(
    getGetWorkspaceSettingQueryKey(key),
  );
  if (single?.status === "error") return undefined;
  if (single?.data !== undefined) return single.data.value ?? null;
  if (requiresSingleWorkspaceSettingRead(key)) return undefined;
  const bulk = queryClient.getQueryData<SettingEntry[]>(getWorkspaceSettingsQueryKey());
  if (bulk === undefined) return undefined;
  return bulk.find((entry) => entry.key === key)?.value ?? null;
}

/**
 * Puts a value the backend confirmed (null: cleared) in the per-key query and,
 * for bulk-seeded keys, the bulk list that `useGetWorkspaceSettings` readers
 * (theme, favorite models) use.
 */
export function seedConfirmedSetting(
  queryClient: QueryClient,
  key: string,
  value: string | null,
): void {
  queryClient.setQueryData<SettingValueResponse>(getGetWorkspaceSettingQueryKey(key), { value });
  if (requiresSingleWorkspaceSettingRead(key)) return;
  queryClient.setQueryData<SettingEntry[]>(getWorkspaceSettingsQueryKey(), (entries) => {
    if (entries === undefined) return entries;
    const others = entries.filter((entry) => entry.key !== key);
    return value === null ? others : [...others, { key, value }];
  });
}

/** Whether a write to `key` is queued or on its way, from any component. */
export function isSettingSaving(key: string): boolean {
  return (inFlight.get(key) ?? 0) > 0;
}

export function subscribeSettingWrites(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changeInFlight(key: string, delta: number): void {
  const count = (inFlight.get(key) ?? 0) + delta;
  if (count > 0) inFlight.set(key, count);
  else inFlight.delete(key);
  for (const listener of listeners) listener();
}
