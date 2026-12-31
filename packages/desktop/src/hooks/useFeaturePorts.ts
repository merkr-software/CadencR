import { translateUi } from "@/lib/i18n/ui";
import { useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/toast";
import {
  getListFeaturePortsQueryKey,
  useListFeaturePorts,
  type AllocatedPort,
} from "@/api/generated";
import { apiErrorCode, apiErrorMessage, isUnanswered } from "@/lib/api-errors";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import { sidebarPollInterval } from "@/lib/sidebar-queries";
import { useSidebarLiveSources } from "@/hooks/useSidebarLiveSources";

/** Stable reference so a row with no ports keeps its memoized props. */
export const NO_PORTS: readonly AllocatedPort[] = [];

type PortsByFeature = Map<number, readonly AllocatedPort[]>;

/** What `useFeaturePorts` returns until a scan says who holds what. */
const NOT_SCANNED: PortsByFeature = new Map();

/** Whether a conversation holds a port; undefined until a scan has looked. */
export function holdsPort(ports: PortsByFeature, featureId: number): boolean | undefined {
  return ports === NOT_SCANNED ? undefined : ports.has(featureId);
}

/**
 * Just under the backend's 5 s scan cache TTL: a focus or mount refetch
 * within 4 s of a scan would only be served that same cached scan.
 */
const PORT_STALE_TIME_MS = 4_000;
/**
 * Failures the backend already backs off from (for 10 s after the scan gives
 * up): retrying sooner would only be answered from that backoff. Anything
 * else (a busy database, a transient read error) gets one quick retry before
 * the user hears of it.
 */
const BACKOFF_ERROR_CODES: ReadonlySet<string> = new Set([
  "PORT_SCAN_TIMEOUT",
  "PORT_SCAN_TOOL_MISSING",
]);

function retryTransientScanFailure(failureCount: number, error: unknown): boolean {
  const code = apiErrorCode(error);
  return failureCount < 1 && (code === null || !BACKOFF_ERROR_CODES.has(code));
}

/**
 * Ports currently held open by each feature's own terminal and agent processes,
 * keyed by feature id. One shared query serves every project section.
 */
export function useFeaturePorts(
  /** A shell or background run is shown: it may open a port any moment. */
  shellsShown = false,
  /** Whether they are on screen, for a caller outside the sidebar; the sidebar's own by default. */
  shown?: boolean,
): PortsByFeature {
  const connected = useConnectionStatusStore((s) => s.status === "connected");
  const lastConnectedAt = useConnectionStatusStore((s) => s.lastConnectedAt);
  const { collapsed } = useSidebarCollapsed();
  const live = useSidebarLiveSources();
  const [mountedAt] = useState(Date.now);
  const portsQuery = useListFeaturePorts({
    query: {
      // A late response from a previous connection cannot populate this scan.
      queryKey: [...getListFeaturePortsQueryKey(), lastConnectedAt],
      // Skip polling while the sidebar is hidden (closed phone drawer or collapsed rail).
      enabled: connected && (shown ?? !collapsed),
      gcTime: 0,
      staleTime: PORT_STALE_TIME_MS,
      retry: retryTransientScanFailure,
      // Each poll scans the process table on the backend (and lists sockets
      // with `lsof` when a process can hold a feature's port), so it keeps
      // the shell badges' cadence: a dev server that came up seconds ago is
      // still news. React Query skips the interval while the document is
      // hidden; a visible-but-unfocused window keeps polling. The backend
      // caches each scan, so several clients share one sweep.
      refetchInterval: (query) =>
        sidebarPollInterval(
          live,
          shellsShown || (query.state.data ?? []).some((entry) => entry.ports.length > 0),
        ),
      refetchOnMount: true,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  });

  useEffect(() => {
    // A lost connection shows in the sidebar's footer, for everything at once.
    if (!portsQuery.error || isUnanswered(portsQuery.error)) return;
    toast.error(
      apiErrorMessage(
        portsQuery.error,
        translateUi("sidebar.ports.detectError", "Failed to detect allocated ports"),
      ),
      {
        id: "sidebar-ports-load-error",
      },
    );
  }, [portsQuery.error]);

  // Query retains its last successful data on errors and while reconnecting.
  // A port badge is a live claim: never revive a previous service's snapshot
  // (the key changes per connection) or a snapshot already stale when this
  // caller mounted, before a fresh scan has confirmed it. A snapshot fresh at
  // mount, or fetched since, stays shown until the next scan replaces it, so
  // a newly mounted sibling section shares it without a mount fetch and
  // without losing its badges once it turns stale.
  // `isSuccess` is false while the latest fetch failed, even with data kept.
  const confirmed =
    connected && portsQuery.isSuccess && portsQuery.dataUpdatedAt + PORT_STALE_TIME_MS > mountedAt;

  return useMemo(() => {
    if (!confirmed) return NOT_SCANNED;
    const byFeatureId: PortsByFeature = new Map();
    for (const entry of portsQuery.data ?? []) {
      if (entry.ports.length > 0) byFeatureId.set(entry.feature_id, entry.ports);
    }
    return byFeatureId;
  }, [confirmed, portsQuery.data]);
}
