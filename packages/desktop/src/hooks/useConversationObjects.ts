import { useEffect, useRef } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  getListFeatureObjectsQueryKey,
  useListFeatureObjects,
  type ConversationObjects,
} from "@/api/generated";
import { WORKING_REFRESH_MS } from "@/hooks/useFeatureRowSummary";
import type { AttentionState } from "@/lib/sidebar-attention";

/**
 * What the agent drew in a conversation (visuals, interactive UIs) and the
 * answers they got. The transcript they come from says nothing when it grows:
 * asked again while the agent works, when the turn ends or waits on the user,
 * and when an interactive question changes (`invalidateUiAsks`).
 */
export function useConversationObjects(
  featureId: number,
  state: AttentionState,
  enabled: boolean,
): UseQueryResult<ConversationObjects | undefined, unknown> {
  const queryClient = useQueryClient();
  const previous = useRef(state);
  useEffect(() => {
    if (previous.current === state) return;
    previous.current = state;
    void queryClient.invalidateQueries({ queryKey: getListFeatureObjectsQueryKey(featureId) });
  }, [featureId, queryClient, state]);
  return useListFeatureObjects(featureId, {
    query: { enabled, refetchInterval: state === "working" ? WORKING_REFRESH_MS : false },
  });
}
