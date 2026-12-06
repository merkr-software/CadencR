import type { QueryClient } from "@tanstack/react-query";
import { getListFeatureUiAsksQueryKey } from "@/api/generated";

/**
 * Lists a conversation's pending `project_ask_ui` asks again, or every
 * conversation's when unknown (a bare `app.ui_asks_changed` after a lagged
 * stream). Two asks can wait in one session behind a single gate, so the
 * gate alone does not show another device that one was answered.
 */
export function invalidateUiAsks(client: QueryClient, featureId: number | undefined): void {
  if (featureId !== undefined) {
    void client.invalidateQueries({ queryKey: getListFeatureUiAsksQueryKey(featureId) });
    return;
  }
  void client.invalidateQueries({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" && query.queryKey[0].endsWith("/ui-asks"),
  });
}
