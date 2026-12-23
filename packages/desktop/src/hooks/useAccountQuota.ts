import { useMemo } from "react";
import { useAgentProfiles, type RuntimeProviderOption } from "@/api/agentRuntime";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAccountQuotaQueryKey,
  useGetAccountQuota,
  useRefreshAccountQuota,
  type AccountQuota,
} from "@/api/generated";
import { useCountdownTick } from "@/hooks/useCountdownTick";
import { apiErrorMessage } from "@/lib/api-errors";
import { nextReset } from "@/lib/quota/quota-model";

/**
 * Turns push what changes; this covers an idle account used elsewhere. The
 * sidebar asks for every installed provider, and each read runs its CLI.
 */
const POLL_MS = 10 * 60_000;
/** An account without limits seldom gains some. */
const UNAVAILABLE_POLL_MS = 60 * 60_000;
/** Providers count down to the second. */
const AFTER_RESET_MS = 5_000;

export interface AccountQuotaView {
  quota: AccountQuota | null;
  isLoading: boolean;
  isRefreshing: boolean;
  /** Why the latest read failed, whether the CLI's or the request's. */
  error: string | null;
  refresh: () => void;
  /** Unix seconds; re-rendered as the next reset nears. */
  now: number;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function pollDelay(quota: AccountQuota | undefined): number {
  if (quota?.unavailable) return UNAVAILABLE_POLL_MS;
  // A reset stays the next one until it has been read again: the countdown
  // renders right after it, which would otherwise push that read back.
  const reset = nextReset(quota?.snapshot, nowSeconds() - AFTER_RESET_MS / 1000);
  if (reset == null) return POLL_MS;
  return Math.min(POLL_MS, Math.max(1_000, reset * 1000 - Date.now() + AFTER_RESET_MS));
}

/** The limits of the account behind a provider's profile, kept current. */
export function useAccountQuota(
  provider: string,
  profile: string | undefined,
  enabled: boolean,
): AccountQuotaView {
  const client = useQueryClient();
  const params = { provider, ...(profile ? { profile } : {}) };
  const query = useGetAccountQuota(params, {
    query: {
      enabled,
      staleTime: 60_000,
      refetchInterval: ({ state }) => (enabled ? pollDelay(state.data) : false),
    },
  });
  const refresh = useRefreshAccountQuota({
    mutation: {
      onSuccess: (quota) => client.setQueryData(getGetAccountQuotaQueryKey(params), quota),
    },
  });
  const quota = query.data ?? null;
  const reset = nextReset(quota?.snapshot, nowSeconds());
  useCountdownTick(useMemo(() => (reset == null ? null : new Date(reset * 1000)), [reset]));
  // A read that succeeded since settles an older failed refresh.
  const refreshError = query.dataUpdatedAt > refresh.submittedAt ? null : refresh.error;
  const failure = refreshError ?? query.error;
  return {
    quota,
    isLoading: query.isLoading,
    isRefreshing: refresh.isPending,
    error: quota?.error ?? (failure ? apiErrorMessage(failure, "") : null),
    refresh: () => refresh.mutate({ data: params }),
    now: nowSeconds(),
  };
}

/**
 * The profiles of a provider when it has several, each with its own account.
 * Empty otherwise, and while unread or failed: the selected one still answers.
 */
export function useQuotaProfiles(provider: RuntimeProviderOption): { id: string; label: string }[] {
  const profiles = useAgentProfiles(provider.profile_capability ? provider.id : undefined);
  const named = profiles.data?.profiles ?? [];
  return named.length > 1 ? named : [];
}
