import { translateUi } from "@/lib/i18n/ui";
import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetFeatureRowDetailsQueryKey,
  getGetFeatureRowSummaryQueryKey,
  useGetFeatureRowSummary,
} from "@/api/generated";
import { apiErrorMessage, UNTIL_ANSWERED } from "@/lib/api-errors";
import type { AttentionState } from "@/lib/sidebar-attention";
import type { RowSummary } from "@/lib/sidebar-row-summary";
import { useSidebarSample } from "@/lib/sidebar-sample-context";
import { remoteRowDetailsQuery, remoteRowSummaryQuery } from "@/hooks/remote-row-summary";

/** Todos move while the agent works: ask again this often until its turn ends. */
export const WORKING_REFRESH_MS = 15_000;

/**
 * The state each conversation's summary was last asked in. Module-wide, not
 * per row: a row scrolled out of the virtual list while a turn ended still
 * refetches when it comes back, and a conversation shown twice (a block and
 * the tree) refetches once.
 */
const seenStates = new Map<number, AttentionState>();

/**
 * The last message and todo progress a row previews, fetched only while `enabled`
 * (an option shows one of them). Asked again when the agent's turn ends and
 * every 15 s while it works; the row's details, if they show, are asked again
 * with it. Rows remounting as the list scrolls reuse the
 * cached answer. A lost connection is no error of the conversation's: the row
 * keeps what it last showed. So does a view that stays mounted off screen
 * (`onScreen`), which asks for nothing until it is back.
 */
export function useFeatureRowSummary(
  featureId: number,
  state: AttentionState,
  enabled: boolean,
  onScreen = true,
): RowSummary | undefined {
  const sample = useSidebarSample();
  const queryClient = useQueryClient();
  // Another machine's row reads from that machine, never every 15 s: each
  // request there counts against this device's rate limit on it.
  // Read at render: the row renders again when its machine goes offline or back.
  const remote = remoteRowSummaryQuery(featureId);
  const active = enabled && onScreen && sample === null && (remote === null || remote.reachable);
  const { data, error } = useGetFeatureRowSummary(featureId, {
    query: {
      ...(remote && { queryKey: remote.queryKey, queryFn: remote.queryFn }),
      enabled: active,
      ...UNTIL_ANSWERED,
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
      for (const queryKey of [
        remoteRowSummaryQuery(featureId)?.queryKey ?? getGetFeatureRowSummaryQueryKey(featureId),
        remoteRowDetailsQuery(featureId)?.queryKey ?? getGetFeatureRowDetailsQueryKey(featureId),
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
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
