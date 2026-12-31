import { useQuery } from "@tanstack/react-query";
import {
  getFeatureRowDetails,
  getGetFeatureRowDetailsQueryKey,
  type FeatureRowDetailsResponse,
  type TodoEntry,
} from "@/api/generated";
import { remoteRowDetailsQuery } from "@/hooks/remote-row-summary";
import { WORKING_REFRESH_MS } from "@/hooks/useFeatureRowSummary";
import { UNTIL_ANSWERED } from "@/lib/api-errors";
import type { AttentionState } from "@/lib/sidebar-attention";
import type { TodoItem } from "@/types/agent";

export interface FeatureRowDetails {
  /** The last text the agent wrote, at length; null when its machine can't tell more than the summary. */
  agentMessage: string | null;
  /** The start of the user's last message; null when there is none, or its machine can't tell. */
  userMessage: string | null;
  /** Empty when there are none, or its machine can't tell. */
  todos: readonly TodoItem[];
}

/**
 * What the row's summary leaves out, read from the machine the conversation
 * runs on. Only for what is on screen: it reads again each time it shows,
 * while the agent works, and when its turn ends (`useFeatureRowSummary`).
 */
export function useFeatureRowDetails(featureId: number, state: AttentionState, onScreen = true) {
  const remote = remoteRowDetailsQuery(featureId);
  return useQuery<FeatureRowDetailsResponse | null, Error, FeatureRowDetails>({
    queryKey: remote?.queryKey ?? getGetFeatureRowDetailsQueryKey(featureId),
    queryFn: remote?.queryFn ?? (({ signal }) => getFeatureRowDetails(featureId, signal)),
    ...UNTIL_ANSWERED,
    enabled: onScreen && (remote === null || remote.reachable),
    staleTime: 0,
    // Another machine's rate limit counts each request (`useFeatureRowSummary`).
    refetchInterval: state === "working" && remote === null ? WORKING_REFRESH_MS : false,
    refetchOnWindowFocus: false,
    select: rowDetails,
  });
}

function rowDetails(response: FeatureRowDetailsResponse | null): FeatureRowDetails {
  return {
    agentMessage: response?.agent_message ?? null,
    userMessage: response?.user_message ?? null,
    todos: (response?.todos ?? []).map(todoItem),
  };
}

function todoItem({ content, active_form, status }: TodoEntry): TodoItem {
  return { content, status, activeForm: active_form ?? "" };
}
