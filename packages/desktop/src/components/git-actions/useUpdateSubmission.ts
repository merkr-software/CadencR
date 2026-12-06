import { useCallback, useMemo, useState } from "react";

import { useUpdateBranch, type UpdateBranchStrategy } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import { updateOutput } from "@/stores/gitRunOutputStores";
import { describeGitUpdateConflictFiles } from "./gitUpdateMessages";
import {
  useGitOutputSubmission,
  type GitOutputSubmissionController,
  type GitOutputSubmissionCopy,
  type GitOutputSubmissionResult,
} from "./useGitOutputSubmission";
import { gitUpdateMutationKey } from "./useGitUpdatePending";

export interface UpdateSubmissionArgs {
  strategy: UpdateBranchStrategy;
  /** The branch being updated and the ref it is updated from, for the toast. */
  branch: string;
  source: string;
}

export interface UpdateSubmissionController extends GitOutputSubmissionController<UpdateSubmissionArgs> {
  /** Owned here so a reopened dialog shows the strategy of the run it shows. */
  strategy: UpdateBranchStrategy;
  setStrategy: (strategy: UpdateBranchStrategy) => void;
}

function submissionCopy({ branch, source }: UpdateSubmissionArgs): GitOutputSubmissionCopy {
  return {
    failure: translateUi("workspace.git.useUpdateSubmission.updateFailed", "Update failed"),
    failureHint: translateUi(
      "workspace.git.useUpdateSubmission.openTheUpdateOutput",
      "Open the update output to inspect the error.",
    ),
    success: translateUi(
      "workspace.git.updateBranchDialog.updatedBranchFromSource",
      "Updated {{branch}} from {{source}}",
      { branch, source },
    ),
    backgroundSuccess: translateUi(
      "workspace.git.useUpdateSubmission.backgroundUpdateCompleted",
      "Background update completed",
    ),
  };
}

export function useUpdateSubmission({
  featureId,
  open,
  onOpenChange,
}: {
  featureId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): UpdateSubmissionController {
  // The key lets the header and the other actions see an update in flight
  // (`useGitUpdatePending`), wherever the dialog is.
  const update = useUpdateBranch({
    mutation: { mutationKey: gitUpdateMutationKey(featureId) },
  });
  const [strategy, setStrategy] = useState<UpdateBranchStrategy>("rebase");

  const run = useCallback(
    async (args: UpdateSubmissionArgs): Promise<GitOutputSubmissionResult> => {
      const result = await update.mutateAsync({
        data: { feature_id: featureId, strategy: args.strategy },
      });
      if (result.outcome !== "conflicts") return { success: true };
      // Paused, not failed: the recovery banner takes over from here.
      return {
        success: true,
        notice: {
          title: translateUi(
            "workspace.git.updateBranchDialog.updatePausedForConflicts",
            "Update paused for conflicts",
          ),
          description: describeGitUpdateConflictFiles(result.conflict_files),
        },
      };
    },
    [featureId, update],
  );

  const controller = useGitOutputSubmission<UpdateSubmissionArgs>({
    featureId,
    open,
    onOpenChange,
    useStore: updateOutput.useStore,
    selectStatus: updateOutput.selectStatus,
    isPending: update.isPending,
    run,
    copy: submissionCopy,
  });

  return useMemo(() => ({ ...controller, strategy, setStrategy }), [controller, strategy]);
}
