import type { UseQueryResult } from "@tanstack/react-query";
import { useListFeatureResources, type FeatureResources } from "@/api/generated";

/** Long enough for a CPU average that means something, short enough to feel live. */
const POLL_MS = 2_000;
/** Figures older than this say nothing about now: the next view starts from a skeleton. */
const KEEP_MS = 10_000;

/**
 * CPU and memory of every conversation's processes, measured again every 2 s.
 * Call it only from what is on screen: the backend measures nothing otherwise.
 */
export function useFeatureResources(): UseQueryResult<FeatureResources[] | undefined, unknown> {
  return useListFeatureResources({
    query: { refetchInterval: POLL_MS, staleTime: 0, gcTime: KEEP_MS, retry: false },
  });
}
