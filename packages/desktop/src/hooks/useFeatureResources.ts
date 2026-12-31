import type { UseQueryResult } from "@tanstack/react-query";
import { useListFeatureResources, type FeatureResources } from "@/api/generated";
import type { AttentionState } from "@/lib/sidebar-attention";

/** Figures older than this say nothing about now: the next view starts from a skeleton. */
const KEEP_MS = 10_000;

/**
 * How closely a view follows the figures. Each poll lists the process table,
 * so what stays on screen for hours follows from further away.
 * - `live`: the processes one by one. Long enough for a CPU average that means
 *   something, short enough to feel live.
 * - `steady`: the totals of an agent at work.
 * - `resting`: nothing is at work, the figures barely move.
 */
export type ResourcePace = "live" | "steady" | "resting";

/** The backend averages the CPU between two polls no further apart than `MAX_WINDOW` (monitor.rs). */
export const PACE_MS: Record<ResourcePace, number> = {
  live: 2_000,
  steady: 5_000,
  resting: 15_000,
};
/** Without a process there is nothing to measure. */
const IDLE_POLL_MS = 60_000;

/** The pace of a view that stays open next to a conversation. */
export function homePace(state: AttentionState): ResourcePace {
  return state === "working" ? "steady" : "resting";
}

const LIVE = { staleTime: 0, gcTime: KEEP_MS, retry: false } as const;

interface MeasureOptions {
  enabled?: boolean;
  pace?: ResourcePace;
}

function measured({ enabled = true, pace = "live" }: MeasureOptions) {
  return {
    ...LIVE,
    enabled,
    refetchInterval: (query: { state: { data?: FeatureResources[] } }) =>
      pace === "resting" && query.state.data?.length === 0 ? IDLE_POLL_MS : PACE_MS[pace],
  };
}

/**
 * CPU and memory of every conversation's processes, measured again at `pace`.
 * Enable it only for what is on screen: the backend measures nothing otherwise.
 */
export function useFeatureResources(
  options: MeasureOptions = {},
): UseQueryResult<FeatureResources[] | undefined, unknown> {
  return useListFeatureResources({ query: measured(options) });
}

/** How many entries a conversation has in the figures: none without a process to measure. */
export function useFeatureResourceCount(
  featureId: number,
  options: MeasureOptions,
): UseQueryResult<number | undefined, unknown> {
  return useListFeatureResources({
    query: {
      ...measured(options),
      select: (features) => features.filter((entry) => entry.feature_id === featureId).length,
    },
  });
}
