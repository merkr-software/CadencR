import { useEffect, useState } from "react";
import { useTerminalStore } from "@/hooks/useTerminalState";
import { SIDEBAR_LIVE_POLL_MS } from "@/lib/sidebar-queries";
import { useSessionStatusStore } from "@/stores/session-status-store";

/**
 * Whether a sidebar shell or port badge can appear without an event: an
 * agent is busy (it may start a server) or this window has a terminal open
 * (a command started in it). At rest the badge polls slow down
 * (`sidebarPollInterval`). It stays live one poll longer once both stop, so a
 * server started at the end of a turn shows within a live poll, and a turn
 * flapping faster than a poll never starves it.
 */
export function useSidebarLiveSources(): boolean {
  const agentBusy = useSessionStatusStore((state) =>
    Object.values(state.bySession).some((entry) => entry.status !== "idle"),
  );
  const terminalOpen = useTerminalStore((state) =>
    Object.values(state.features).some((feature) => feature.root !== null),
  );
  const liveNow = agentBusy || terminalOpen;
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (liveNow) {
      setLingering(true);
      return undefined;
    }
    // One more live poll after the last source stops, with a margin.
    const timer = window.setTimeout(() => setLingering(false), SIDEBAR_LIVE_POLL_MS * 1.5);
    return () => window.clearTimeout(timer);
  }, [liveNow]);
  return liveNow || lingering;
}
