import { translateUi } from "@/lib/i18n/ui";
import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetFeatureRowSummaryQueryKey, useGetFeatureRowSummary } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import type { AttentionState } from "@/lib/sidebar-attention";
import type { RowSummary } from "@/lib/sidebar-row-summary";
import { useSidebarSample } from "@/lib/sidebar-sample-context";
import { remoteRowSummaryQuery } from "@/hooks/remote-row-summary";

/** Todos move while the agent works: ask again this often until its turn ends. */
const WORKING_REFRESH_MS = 15_000;

/**
 * The state each conversation's summary was last asked in. Module-wide, not
 * per row: a row scrolled out of the virtual list while a turn ended still
 * refetches when it comes back, and a conversation shown twice (a block and
 * the tree) refetches once.
 */
const seenStates = new Map<number, AttentionState>();

/**
 * The last reply and todo progress a row previews, fetched only while `enabled`
 * (an option shows one of them). Asked again when the agent's turn ends and
 * every 15 s while it works. Rows remounting as the list scrolls reuse the
 * cached answer.
 */
export function useFeatureRowSummary(
  featureId: number,
  state: AttentionState,
  enabled: boolean,
): RowSummary | undefined {
  const sample = useSidebarSample();
  const queryClient = useQueryClient();
  // Another machine's row reads from that machine, never every 15 s: each
  // request there counts against this device's rate limit on it.
  // Read at render: the row renders again when its machine goes offline or back.
  const remote = remoteRowSummaryQuery(featureId);
  const active = enabled && sample === null && (remote === null || remote.reachable);
  const { data, error } = useGetFeatureRowSummary(featureId, {
    query: {
      ...(remote && { queryKey: remote.queryKey, queryFn: remote.queryFn }),
      enabled: active,
      retry: false,
      staleTime: 5 * 60_000,
      refetchInterval: state === "working" && remote === null ? WORKING_REFRESH_MS : false,
      refetchOnWindowFocus: false,
    },
  });

  useEffect(() => {
    if (!active) return;
    const previous = seenStates.get(featureId);
    seenStates.set(featureId, state);
    if (previous === "working" && state !== "working") {
      const queryKey =
        remoteRowSummaryQuery(featureId)?.queryKey ?? getGetFeatureRowSummaryQueryKey(featureId);
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [active, featureId, queryClient, state]);

  return useMemo(() => {
    if (sample) return sample.summaries.get(featureId);
    if (!enabled) return undefined;
    if (error) {
      return {
        preview: null,
        todos: null,
        error: apiErrorMessage(
          error,
          translateUi(
            "sidebar.useFeatureRowSummary.couldnTLoadTheRowSummary",
            "Couldn't load the row summary",
          ),
        ),
      };
    }
    if (!data) return undefined;
    return { preview: data.preview ?? null, todos: data.todos ?? null, error: null };
  }, [data, enabled, error, featureId, sample]);
}
