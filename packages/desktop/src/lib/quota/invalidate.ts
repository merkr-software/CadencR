import type { QueryClient } from "@tanstack/react-query";
import { getGetAccountQuotaQueryKey, getGetQuotaPauseQueryKey } from "@/api/generated";

/**
 * Read limits and paused conversations again after `app.quotas_changed`,
 * which names a provider or a conversation, or nothing after a lagged stream.
 */
export function invalidateQuotas(
  client: QueryClient,
  { provider, featureId }: { provider?: string; featureId?: number },
): void {
  const bare = provider === undefined && featureId === undefined;
  if (provider !== undefined) {
    void client.invalidateQueries({ queryKey: getGetAccountQuotaQueryKey({ provider }) });
  }
  if (featureId !== undefined) {
    void client.invalidateQueries({ queryKey: getGetQuotaPauseQueryKey(featureId) });
  }
  if (!bare) return;
  void client.invalidateQueries({ queryKey: getGetAccountQuotaQueryKey().slice(0, 1) });
  void client.invalidateQueries({
    predicate: ({ queryKey: [url] }) => typeof url === "string" && url.endsWith("/quota-pause"),
  });
}
