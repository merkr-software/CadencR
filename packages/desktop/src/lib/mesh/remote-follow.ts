import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  getListRemoteFollowsQueryKey,
  type RemoteFollow,
  useListRemoteFollows,
} from "@/api/generated";
import { queryClient as appQueryClient } from "@/lib/queryClient";
import type { MachineClient } from "./machine-client";
import { listMachineRemoteFollows } from "./machine-api";

/**
 * Where a conversation followed on another machine stands, as this machine
 * last heard it (`GET /api/features/{id}/remote-follows`): the service's
 * follow loop records it, `app/mesh_follow_changed` says when to refetch.
 */
export type RemoteFollowState = "running" | "waiting" | "done" | "failed" | "gone";

const STATES: readonly RemoteFollowState[] = ["running", "waiting", "done", "failed", "gone"];

function isRemoteFollowState(value: string): value is RemoteFollowState {
  return STATES.some((state) => state === value);
}

/** An unknown state (a newer peer) reads as running until it settles. */
export function remoteFollowState(follow: RemoteFollow): RemoteFollowState {
  return isRemoteFollowState(follow.state) ? follow.state : "running";
}

export interface RemoteFollowLookup {
  follow: RemoteFollow | null;
  isLoading: boolean;
  isError: boolean;
}

/**
 * The machine whose conversation follows: null for this one, else the machine
 * a remote transcript shows (`MachineScope`), read through its client.
 */
export type FollowOwner = { nodeId: string; client: () => MachineClient } | null;

/** Another machine's follows of its conversation `featureId`: ids collide across machines. */
export function machineRemoteFollowsKey(nodeId: string, featureId?: number): readonly unknown[] {
  return featureId === undefined
    ? ["mesh", nodeId, "remote-follows"]
    : ["mesh", nodeId, "remote-follows", featureId];
}

/**
 * The follow of `sessionUuid` on `nodeId` by conversation `featureId` of
 * `owner`'s machine. One query per conversation, shared by every card and
 * gate in its transcript; refetched only when that machine says it changed.
 */
export function useRemoteFollow(
  featureId: number | null,
  nodeId: string,
  sessionUuid: string | null,
  owner: FollowOwner = null,
): RemoteFollowLookup {
  const wanted = featureId !== null && sessionUuid !== null;
  const id = featureId ?? 0;
  const local = useListRemoteFollows(id, {
    query: { enabled: wanted && owner === null, staleTime: Infinity },
  });
  const there = useQuery({
    queryKey: machineRemoteFollowsKey(owner?.nodeId ?? "", id),
    queryFn: ({ signal }) =>
      owner ? listMachineRemoteFollows(owner.client(), id, signal) : Promise.resolve([]),
    enabled: wanted && owner !== null,
    staleTime: Infinity,
  });
  const { data, isLoading, isError } = owner === null ? local : there;
  return useMemo(() => {
    const follow =
      data?.find((entry) => entry.node_id === nodeId && entry.session_uuid === sessionUuid) ?? null;
    return { follow, isLoading, isError };
  }, [data, isError, isLoading, nodeId, sessionUuid]);
}

/** That machine's `mesh_follow_changed` (or its socket reopened): refetch its follows. */
export function invalidateMachineRemoteFollows(nodeId: string, featureId?: number): void {
  void appQueryClient.invalidateQueries({ queryKey: machineRemoteFollowsKey(nodeId, featureId) });
}

/**
 * `app/mesh_follow_changed`: refetch that conversation's follows, or every
 * one shown when the event lost its payload (the socket lagged).
 */
export function invalidateRemoteFollows(queryClient: QueryClient, featureId?: number): void {
  if (featureId !== undefined) {
    void queryClient.invalidateQueries({ queryKey: getListRemoteFollowsQueryKey(featureId) });
    return;
  }
  void queryClient.invalidateQueries({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" && query.queryKey[0].endsWith("/remote-follows"),
  });
}
