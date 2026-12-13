import type { QueryClient } from "@tanstack/react-query";
import { getGetPrMergeStatusQueryKey, type PrMergeStatus } from "@/api/generated";
import { seedQuery } from "./render-with-queries";

export function mergeStatus(overrides: Partial<PrMergeStatus> = {}): PrMergeStatus {
  return {
    pr_number: 42,
    head_sha: "abc123",
    approvals: { reviewers: [], approved_count: 0, required: null, satisfied: null },
    readiness: "ready",
    reasons: [],
    can_merge: true,
    methods: ["squash", "merge"],
    default_method: "squash",
    actions: ["merge"],
    cancellable: false,
    delete_source_branch: { default: false, configurable: true, deferred: false },
    fetched_at: 1,
    ...overrides,
  };
}

export function readyToMerge(featureId: number, prNumber: number) {
  return (client: QueryClient) => {
    const key = getGetPrMergeStatusQueryKey({ feature_id: featureId, pr_number: prNumber });
    seedQuery(client, key, mergeStatus({ pr_number: prNumber, head_sha: "abc" }));
  };
}
