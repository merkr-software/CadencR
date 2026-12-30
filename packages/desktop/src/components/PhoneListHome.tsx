import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useIsFetching } from "@tanstack/react-query";
import { useListProjects } from "@/api/generated";
import { useInFlightApiCount } from "@/api/in-flight";
import { PhoneHomeFrame } from "@/components/PhoneHomeChrome";
import { prefetchAgentSession } from "@/components/lazy/agent-session-chunk";
import { scheduleIdle } from "@/lib/schedule-idle";

/**
 * The page under the phone's list (`#/`): the drawer covers it, so it only
 * holds the header's place and fetches the conversation view for the next tap.
 */
export function PhoneListHome(): ReactElement {
  const [prefetched, setPrefetched] = useState(false);
  const onPrefetched = useCallback(() => setPrefetched(true), []);
  return (
    <PhoneHomeFrame>
      {prefetched ? null : <ConversationViewPrefetch onDone={onPrefetched} />}
    </PhoneHomeFrame>
  );
}

/** How long the conversation view's prefetch waits for an idle period before it runs anyway. */
export const CONVERSATION_VIEW_PREFETCH_TIMEOUT_MS = 2_000;
/** How long after the projects the list's other requests may hold it back. */
export const CONVERSATION_VIEW_PREFETCH_MAX_WAIT_MS = 10_000;

/**
 * The phone layout boots without the conversation view's chunk (the largest
 * one): fetched at boot, it would compete with pairing, the runtime config and
 * the list's own requests for the browser's six connections and cellular
 * bandwidth. It is fetched at the first idle period once those requests have
 * settled, or as soon as a row is pressed (`preloadPressedConversation`).
 * The list keeps asking for more (ports, git stats, plan limits), so they hold
 * it back for a while only. A leaf that leaves once done, so later requests re-render nothing here.
 */
function ConversationViewPrefetch({ onDone }: { onDone: () => void }): null {
  const { isPending: projectsPending } = useListProjects();
  const isFetching = useIsFetching();
  const inFlightApiCount = useInFlightApiCount();
  const settled = !projectsPending && isFetching === 0 && inFlightApiCount === 0;
  const fetchView = useCallback(() => {
    onDone();
    void prefetchAgentSession();
  }, [onDone]);
  useEffect(() => {
    if (!settled) return undefined;
    return scheduleIdle(fetchView, { timeout: CONVERSATION_VIEW_PREFETCH_TIMEOUT_MS });
  }, [fetchView, settled]);
  useEffect(() => {
    if (projectsPending) return undefined;
    const timer = setTimeout(fetchView, CONVERSATION_VIEW_PREFETCH_MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [fetchView, projectsPending]);
  return null;
}
