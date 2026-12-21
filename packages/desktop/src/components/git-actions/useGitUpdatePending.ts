import { useMutationPending } from "@/hooks/query-activity";

export function gitUpdateMutationKey(featureId: number): readonly ["git-update", number] {
  return ["git-update", featureId];
}

export function useGitUpdatePending(featureId: number): boolean {
  return useMutationPending({ mutationKey: gitUpdateMutationKey(featureId), exact: true });
}
