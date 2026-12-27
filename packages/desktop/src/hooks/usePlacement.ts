import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PlacementAnswer } from "@/api/generated";
import { placementQueryOptions, unreachableMachineIds } from "@/lib/mesh/placement";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/** Auto's answer while a picker shows it. */
export type PlacementState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; error: unknown; retry: () => void }
  | { status: "ready"; answer: PlacementAnswer };

/**
 * Where Auto would run a new task of `projectId` with `providerId`, asked of
 * the service serving this client, the machines this client cannot reach
 * excluded. Asked again when the provider changes; idle while `enabled` is
 * false or the project or provider is unknown.
 */
export function usePlacement(
  projectId: number | undefined,
  providerId: string | null | undefined,
  enabled: boolean,
): PlacementState {
  const peerIds = useMachineRegistryStore((state) => state.peerIds);
  const machines = useMachineRegistryStore((state) => state.machines);
  const excluded = useMemo(() => unreachableMachineIds(peerIds, machines), [machines, peerIds]);
  const known = projectId !== undefined && projectId > 0 && Boolean(providerId);
  const query = useQuery({
    ...placementQueryOptions({ projectId: projectId ?? 0, providerId: providerId ?? "", excluded }),
    enabled: enabled && known,
  });
  const { data: answer, error, isError, isFetching, refetch } = query;
  // A background refetch keeps the answer shown: only a first ask is loading.
  const loading = !answer && isFetching;
  return useMemo((): PlacementState => {
    if (answer) return { status: "ready", answer };
    if (isError) return { status: "error", error, retry: () => void refetch() };
    return loading ? { status: "loading" } : { status: "idle" };
  }, [answer, error, isError, loading, refetch]);
}
