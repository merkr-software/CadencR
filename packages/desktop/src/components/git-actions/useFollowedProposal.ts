import { useGetPrFollowUp, type GitStatusSnapshot, type PrSummary } from "@/api/generated";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";

/**
 * The branch's pull request, unless it is over and the branch has more to
 * propose: a new one is then what the user needs.
 *
 * Only Git can tell for a merged one: after a squash the branch still counts as
 * ahead of its target. Until it answered, or when it could not, the merged one
 * stays: it is shown elsewhere too, and hides nothing the user has to know.
 */
export function useFollowedProposal(
  featureId: number,
  snapshot: GitStatusSnapshot | undefined,
): PrSummary | undefined {
  const pr = usePrStatusStore(selectPrStatus(featureId))?.pr ?? undefined;
  const ahead = (snapshot?.ahead_of_target ?? 0) > 0;
  const merged = pr?.state === "merged";
  const followUp = useGetPrFollowUp(
    { feature_id: featureId, proposed_sha: pr?.head_sha ?? "" },
    {
      query: {
        enabled: merged && ahead && !!pr?.head_sha,
        // One answer per state of the branch and of its target.
        queryKey: [
          "pr-follow-up",
          featureId,
          pr?.head_sha,
          snapshot?.head_sha,
          snapshot?.target_branch,
          snapshot?.ahead_of_target,
        ],
        staleTime: Infinity,
        retry: false,
      },
    },
  );
  if (!pr || !ahead) return pr;
  if (pr.state === "closed") return undefined;
  return merged && (followUp.data?.commit_count ?? 0) > 0 ? undefined : pr;
}
