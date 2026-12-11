import type { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  getListRemoteFollowsQueryKey,
  type RemoteFollow,
  useListRemoteFollows,
} from "@/api/generated";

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
 * The follow of `sessionUuid` on `nodeId` by conversation `featureId`. One
 * query per conversation, shared by every card and gate in its transcript;
 * refetched only when the service says it changed.
 */
export function useRemoteFollow(
  featureId: number | null,
  nodeId: string,
  sessionUuid: string | null,
): RemoteFollowLookup {
  const query = useListRemoteFollows(featureId ?? 0, {
    query: { enabled: featureId !== null && sessionUuid !== null, staleTime: Infinity },
  });
  const { data, isLoading, isError } = query;
  return useMemo(() => {
    const follow =
      data?.find((entry) => entry.node_id === nodeId && entry.session_uuid === sessionUuid) ?? null;
    return { follow, isLoading, isError };
  }, [data, isError, isLoading, nodeId, sessionUuid]);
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
