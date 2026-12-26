import { useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement, ReactNode } from "react";
import { AlertTriangleIcon } from "lucide-react";
import { LaunchGraph } from "@/components/agent-session/launch/LaunchGraph";
import { LaunchOutput } from "@/components/agent-session/launch/LaunchOutput";
import { WorktreeSetupHeader } from "@/components/WorktreeSetupHeader";
import {
  useWorktreeSetup,
  type WorktreeSetupDetailsProps,
  type WorktreeSetupInput,
} from "@/hooks/useWorktreeSetup";

function WorktreeSetupFrame({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col bg-background" data-worktree-setup>
      {children}
    </div>
  );
}

export function WorktreeSetupSection(props: WorktreeSetupInput): ReactElement | null {
  const setup = useWorktreeSetup(props);
  if (!setup) return null;
  return (
    <WorktreeSetupFrame>
      <WorktreeSetupHeader {...setup.header} className="px-3 py-1.5 desktop:px-6" />
      {setup.header.isOpen && <WorktreeSetupDetails {...setup.details} />}
    </WorktreeSetupFrame>
  );
}

export function WorktreeSetupDetailsPanel(props: WorktreeSetupDetailsProps): ReactElement {
  return (
    <WorktreeSetupFrame>
      <WorktreeSetupDetails {...props} />
    </WorktreeSetupFrame>
  );
}

function WorktreeSetupDetails({
  branch,
  branchExists,
  healthError,
  isMissing,
  place,
  featureId,
  sessionId,
  onRetrySetup,
}: WorktreeSetupDetailsProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-1.5 border-t border-border/50 px-3 py-2 desktop:px-6">
      {isMissing && <MissingWorktreeWarning branch={branch} branchExists={branchExists} />}
      {healthError != null && (
        <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t(
              "conversation.worktreeSetupSection.couldNotVerifyWhetherTheWorktreeAnd",
              "Could not verify whether the worktree and branch still exist.",
            )}
          </span>
        </div>
      )}
      <LaunchGraph place={place} trunk={place.base} onRetrySetup={onRetrySetup} />
      <LaunchOutput sessionId={sessionId} featureId={featureId} />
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
