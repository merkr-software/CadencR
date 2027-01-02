import { useMemo } from "react";

import type { ThreadBranch } from "@/api/generated";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { otherOpenPrs, prForBranch, threadPrs, type ThreadPr } from "@/lib/thread-prs";
import {
  selectGitDisplayStatus,
  selectGitStatusHealth,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import { checkoutOf, threadBranchesOf } from "./thread-branches";

export interface BranchSummary {
  /** The branch checked out where the conversation works; null until it is known. */
  name: string | null;
  /** Its entry among the conversation's branches; undefined when it is not one of them. */
  branch: ThreadBranch | undefined;
  /** What it merges into and is compared with, null when it has none of its own. */
  target: string | null;
  pr: ThreadPr | undefined;
  /** The conversation's branches besides this one. */
  others: readonly ThreadBranch[];
  /** The open pull requests of those. */
  otherPrs: readonly ThreadPr[];
  /** The Git status was read, or failed: an unknown name is an answer, not a wait. */
  known: boolean;
}

/**
 * What the header says about the conversation's branch. The live checkout
 * wins: the agent, or the user in a terminal, may have switched since the
 * worktree was made. While the worktree is being made, the status still
 * describes the project folder, so the branch announced for it is named; once
 * making it failed, the project folder is where the Git actions run.
 */
export function useBranchSummary(
  featureId: number,
  worktree: WorktreeSetupState | null,
): BranchSummary {
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const prStatus = usePrStatusStore(selectPrStatus(featureId));
  const failed = useGitStatusStore((state) =>
    Boolean(selectGitStatusHealth(featureId)(state)?.statusError),
  );
  const creating = worktree?.status === "creating";
  const announced = worktree?.branch || null;
  return useMemo(() => {
    const branches = snapshot ? threadBranchesOf(snapshot) : [];
    const checkout = snapshot && !creating ? checkoutOf(snapshot, branches) : undefined;
    const prs = threadPrs(prStatus);
    const branch = checkout?.branch;
    const pr = branch && prForBranch(prs, branch);
    return {
      name: checkout?.name ?? announced,
      branch,
      target: branch?.target_branch ?? null,
      pr,
      others: creating ? [] : branches.filter((entry) => entry !== branch),
      otherPrs: otherOpenPrs(prs, pr),
      known: snapshot !== undefined || failed,
    };
  }, [announced, creating, failed, prStatus, snapshot]);
}
