import type { QueryFunction } from "@tanstack/react-query";
import type { FeatureRowSummaryResponse } from "@/api/generated";
import { lookupRemoteConversation } from "@/hooks/useRemoteSidebar";
import { getMachineFeatureRowSummary } from "@/lib/mesh/machine-api";
import { requireMachineClient } from "@/lib/mesh/machine-registry";
import { limitMachineRequest } from "@/lib/mesh/machine-request-limit";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";

export interface RemoteRowSummaryQuery {
  queryKey: readonly unknown[];
  queryFn: QueryFunction<FeatureRowSummaryResponse>;
  /** Its machine answers: an offline row keeps what it last showed. */
  reachable: boolean;
}

/**
 * Where a row of another machine reads its summary, in place of the
 * generated client's: that machine, its own feature id, a key scoped to it,
 * and a few rows at a time (`limitMachineRequest`). Null for this machine's rows.
 */
export function remoteRowSummaryQuery(rowId: number): RemoteRowSummaryQuery | null {
  if (!isRemoteRowId(rowId)) return null;
  const conversation = lookupRemoteConversation(rowId);
  const nodeId = conversation?.nodeId ?? "";
  const featureId = conversation?.featureId ?? 0;
  return {
    queryKey: ["mesh", nodeId, "row-summary", featureId],
    queryFn: ({ signal }) =>
      limitMachineRequest(nodeId, () =>
        getMachineFeatureRowSummary(requireMachineClient(nodeId), featureId, signal),
      ),
    reachable: conversation !== undefined && !conversation.offline,
  };
}
