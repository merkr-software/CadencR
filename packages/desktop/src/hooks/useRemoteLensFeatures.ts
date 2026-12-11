import { useMemo } from "react";
import type { Feature } from "@/api/generated";
import { useRemoteSidebar } from "@/hooks/useRemoteSidebar";
import { deriveAttention, type AttentionState } from "@/lib/sidebar-attention";
import type { LiveAgentStatus } from "@/types/agent";
import { featureMatchesSidebarFilter, sidebarFilterTerms } from "@/lib/sidebar-filter";
import { useSidebarFilterQuery } from "@/stores/sidebar-filter-store";
import { selectRemoteFeatureStatus, useRemoteStatusStore } from "@/stores/remote-status-store";

const NO_FEATURES: readonly Feature[] = [];

function parseLiveStatus(value: string | undefined): LiveAgentStatus {
  return value === "agent" || value === "question" ? value : "idle";
}
const NO_LIVE_META = {};

/**
 * Other machines' conversations for the cross-project lenses, as rows keyed
 * by their handles (`RemoteConversation.feature`), with the state the status
 * lens groups them by. `filtered` applies the sidebar filter.
 */
export function useRemoteLensFeatures(
  filtered: boolean,
  enabled: boolean,
): { features: readonly Feature[]; stateOf: (featureId: number) => AttentionState } {
  const merged = useRemoteSidebar();
  const query = useSidebarFilterQuery();
  // One primitive for the listed rows: only a row's status changing regroups the lens.
  const statuses = useRemoteStatusStore((state) =>
    enabled
      ? merged.all.map((row) => selectRemoteFeatureStatus(state, row.nodeId, row.featureId)).join()
      : "",
  );
  const features = useMemo(() => {
    if (!enabled || merged.all.length === 0) return NO_FEATURES;
    const all = merged.all.map((conversation) => conversation.feature);
    if (!filtered || !query) return all;
    const terms = sidebarFilterTerms(query);
    return all.filter((feature) =>
      featureMatchesSidebarFilter(terms, feature, NO_LIVE_META, undefined),
    );
  }, [enabled, filtered, merged.all, query]);
  const stateOf = useMemo(() => {
    const byRow = new Map<number, AttentionState>();
    const listed = statuses === "" ? [] : statuses.split(",");
    merged.all.forEach((row, index) => {
      const status = row.offline ? "idle" : parseLiveStatus(listed[index]);
      byRow.set(row.rowId, deriveAttention({ featureId: row.rowId, status, mark: "none" }).state);
    });
    return (featureId: number): AttentionState => byRow.get(featureId) ?? "idle";
  }, [merged.all, statuses]);
  return useMemo(() => ({ features, stateOf }), [features, stateOf]);
}
