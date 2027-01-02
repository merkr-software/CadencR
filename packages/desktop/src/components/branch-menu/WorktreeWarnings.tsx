import type { ReactElement } from "react";
import { AlertTriangleIcon } from "lucide-react";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { useUiTranslation } from "@/lib/i18n/ui";

/** What is wrong with the worktree itself: its folder is gone, or could not be checked. */
export function WorktreeWarnings({
  worktree: { branch, branchExists, healthError, isMissing },
}: {
  worktree: WorktreeSetupState;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (isMissing) return <MissingWorktreeWarning branch={branch} branchExists={branchExists} />;
  if (healthError == null) return null;
  return (
    <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {t(
          "conversation.worktreeSetupSection.couldNotVerifyWhetherTheWorktreeAnd",
          "Could not verify whether the worktree and branch still exist.",
        )}
      </span>
    </div>
  );
}

function MissingWorktreeWarning({
  branch,
  branchExists,
}: {
  branch: string;
  branchExists: boolean | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const branchStatus =
    branchExists === true
      ? branch
        ? t(
            "conversation.worktreeSetupSection.branchStillExists",
            "The branch {{branch}} still exists.",
            { branch },
          )
        : t(
            "conversation.worktreeSetupSection.recordedBranchStillExists",
            "The branch recorded for this session still exists.",
          )
      : branchExists === false
        ? branch
          ? t(
              "conversation.worktreeSetupSection.branchRemoved",
              "The branch {{branch}} was also removed.",
              { branch },
            )
          : t(
              "conversation.worktreeSetupSection.recordedBranchRemoved",
              "The branch recorded for this session was also removed.",
            )
        : t(
            "conversation.worktreeSetupSection.branchStatusUnknown",
            "The branch status could not be determined.",
          );
  return (
    <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {t(
          "conversation.worktreeSetupSection.worktreeRemoved",
          "This worktree was removed from the machine. {{branchStatus}} Cadencr is using the project folder instead.",
          { branchStatus },
        )}
      </span>
    </div>
  );
}
