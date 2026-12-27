import type { QueryFunction } from "@tanstack/react-query";
import { lookupRemoteConversation } from "@/hooks/useRemoteSidebar";
import { getMachineFeatureRowDetails, getMachineFeatureRowSummary } from "@/lib/mesh/machine-api";
import type { MachineClient } from "@/lib/mesh/machine-client";
import { requireMachineClient } from "@/lib/mesh/machine-registry";
import { limitMachineRequest } from "@/lib/mesh/machine-request-limit";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";

export interface RemoteRowQuery<T> {
  queryKey: readonly unknown[];
  queryFn: QueryFunction<T>;
  /** Its machine answers: an offline row keeps what it last showed. */
  reachable: boolean;
}

/**
 * Where a row of another machine reads what it shows, in place of the
 * generated client's: that machine, its own feature id, a key scoped to it,
 * and a few rows at a time (`limitMachineRequest`). Null for this machine's rows.
 */
function remoteRowQuery<T>(
  rowId: number,
  name: "row-summary" | "row-details",
  read: (client: MachineClient, featureId: number, signal: AbortSignal) => Promise<T>,
): RemoteRowQuery<T> | null {
  if (!isRemoteRowId(rowId)) return null;
  const conversation = lookupRemoteConversation(rowId);
  const nodeId = conversation?.nodeId ?? "";
  const featureId = conversation?.featureId ?? 0;
  return {
    queryKey: ["mesh", nodeId, name, featureId],
    queryFn: ({ signal }) =>
      limitMachineRequest(nodeId, () => read(requireMachineClient(nodeId), featureId, signal)),
    reachable: conversation !== undefined && !conversation.offline,
  };
}

export const remoteRowSummaryQuery = (rowId: number) =>
  remoteRowQuery(rowId, "row-summary", getMachineFeatureRowSummary);

export const remoteRowDetailsQuery = (rowId: number) =>
  remoteRowQuery(rowId, "row-details", getMachineFeatureRowDetails);
