import { useEffect } from "react";
import { useGetSessionGoal, type SessionGoal } from "@/api/generated";
import { forgetAskedChange } from "./useGoalActions";

export interface SessionGoalRead {
  goal: SessionGoal | null | undefined;
  /** It could not be read, and nothing is known of it. */
  unread: boolean;
  retrying: boolean;
  retry: () => void;
}

/** The goal of a conversation, for each place that shows it. */
export function useSessionGoal(
  sessionDbId: number | null | undefined,
  active: boolean,
): SessionGoalRead {
  const { data, errorUpdateCount, isFetching, refetch } = useGetSessionGoal(sessionDbId ?? 0, {
    query: { enabled: active && sessionDbId != null },
  });
  useEffect(() => {
    if (data === null && sessionDbId != null) forgetAskedChange(sessionDbId);
  }, [data, sessionDbId]);
  return {
    goal: data,
    // A retry clears the error before it has an answer: keep saying it until then.
    unread: data === undefined && errorUpdateCount > 0,
    retrying: isFetching,
    retry: () => void refetch(),
  };
}
