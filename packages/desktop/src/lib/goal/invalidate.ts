import type { QueryClient } from "@tanstack/react-query";
import { getGetSessionGoalQueryKey } from "@/api/generated";

/**
 * Read a conversation's goal again after `app.session_goal_changed`, or every
 * goal when the event names no session (a lagged stream, a reconnection).
 */
export function invalidateGoals(client: QueryClient, sessionId?: number): Promise<void> {
  return client.invalidateQueries(
    sessionId === undefined
      ? {
          predicate: ({ queryKey: [url] }) =>
            typeof url === "string" && /^\/api\/sessions\/\d+\/goal$/.test(url),
        }
      : { queryKey: getGetSessionGoalQueryKey(sessionId) },
  );
}
