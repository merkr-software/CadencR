import { useEffect } from "react";
import { focusManager, QueryClient } from "@tanstack/react-query";
import { useVisibility } from "@cadencr/tab-sdk/react";

/** Coming back to the page reads again what is older than this. */
const STALE_AFTER_MS = 60_000;

export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_AFTER_MS,
        gcTime: 15 * 60_000,
        // Cadencr already waits and retries; the page says what failed.
        retry: false,
        networkMode: "always",
        refetchOnReconnect: false,
      },
      mutations: { networkMode: "always" },
    },
  });
}

/** A page is seen when Cadencr shows it, whatever has the keyboard. */
export function useFocusFollowsVisibility(): void {
  const visible = useVisibility();
  useEffect(() => focusManager.setFocused(visible), [visible]);
}
