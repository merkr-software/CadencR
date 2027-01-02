import type { ReactElement } from "react";
import { ChevronDownIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react";

import { useUpdateTargetBranch, type GitStatusSnapshot, type ThreadBranch } from "@/api/generated";
import { CopyButton } from "@/components/CopyButton";
import { localTargetBranchName } from "@/components/git-actions/gitUpdateSource";
import { prStatusFacts, PrToneDot, TONE_TEXT } from "@/components/PrStatusIndicators";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { openPullRequestExternally } from "@/lib/pr-merge";
import type { ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { BRANCH_MENU_BUTTON_CLASS, BranchMenuRow } from "./BranchMenuRow";
import { DETACHED_HEAD } from "./thread-branches";
import { BranchOriginLabel, UnlinkButton } from "./ThreadBranchRow";
import { UnlinkedCheckoutNote } from "./UnlinkedCheckoutNote";

/** The branch checked out, whole: two of them often differ by their last characters only. */
export function CheckoutRow({
  featureId,
  name,
  branch,
  linked,
}: {
  featureId: number;
  name: string;
  branch: ThreadBranch | undefined;
  /** One of the conversation's branches. */
  linked: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <BranchMenuRow label={t("workspace.git.branchMenu.branch", "Branch")} className="gap-y-0">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 font-mono wrap-anywhere">{name}</span>
        {name !== DETACHED_HEAD && (
          <CopyButton
            text={name}
            label={t("conversation.worktreeSetupHeader.copyBranchName", "Copy branch name")}
            copiedLabel={t(
              "conversation.worktreeSetupHeader.copiedBranchName",
              "Copied branch name",
            )}
            className="hover:text-foreground phone:flex phone:size-11 phone:items-center phone:justify-center"
          />
        )}
      </span>
      {branch && branch.origin !== "provisioned" && (
        <span className="ml-auto flex items-center gap-1.5">
          <BranchOriginLabel origin={branch.origin} />
          <UnlinkButton featureId={featureId} branch={branch} className="opacity-100" />
        </span>
      )}
      {!linked && <UnlinkedCheckoutNote featureId={featureId} name={name} />}
    </BranchMenuRow>
  );
}

/** Where the branch goes: what it is compared with and merges into. Click to change it. */
export function TargetRow({
  branch,
  target,
  snapshot,
  onEdit,
}: {
  branch: ThreadBranch;
  target: string | null;
  snapshot: GitStatusSnapshot;
  onEdit: (branch: ThreadBranch) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const ahead = snapshot.ahead_of_target;
  const behind = snapshot.behind_target ?? 0;
  return (
    <BranchMenuRow label={t("workspace.git.branchMenu.target", "Target")} className="flex-nowrap">
      <button
        type="button"
        data-branch-target-field
        onClick={() => onEdit(branch)}
        aria-label={t(
          "workspace.git.branchMenu.changeTarget",
          "Target {{target}}, change the target of {{branch}}",
          {
            target: target ?? t("workspace.git.threadBranchRow.defaultTarget", "default target"),
            branch: branch.name,
          },
        )}
        className={cn(BRANCH_MENU_BUTTON_CLASS, "flex-1 border bg-muted/40 px-2 hover:bg-accent")}
      >
        <span className="min-w-0 flex-1 truncate font-mono phone:whitespace-normal phone:wrap-anywhere">
          {target ?? t("workspace.git.threadBranchRow.defaultTarget", "default target")}
        </span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {/* Absent when the target is no branch here: "↑0 ↓0" would read as up to date. */}
      {snapshot.target_resolved === true && (
        <span
          className="flex shrink-0 gap-1.5 font-mono text-muted-foreground tabular-nums"
          title={t(
            "workspace.git.branchMenu.divergence",
            "Commits ahead: {{ahead}}. Commits behind: {{behind}}.",
            { ahead, behind },
          )}
        >
          <span className={ahead > 0 ? "text-foreground" : undefined}>↑{ahead}</span>
          <span className={behind > 0 ? TONE_TEXT.blocked : undefined}>↓{behind}</span>
        </span>
      )}
    </BranchMenuRow>
  );
}

/**
 * The branch the worktree was forked from. When the target is another one, the
 * branch would merge somewhere else than where it came from: said, and one
 * click from right.
 */
export function BaseRow({
  featureId,
  branch,
  base,
  target,
}: {
  featureId: number;
  branch: ThreadBranch | undefined;
  base: string;
  target: string | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const { mutate, isPending } = useUpdateTargetBranch({
    mutation: {
      onError: (error) =>
        toastError(
          error,
          translateUi(
            "workspace.git.branchPicker.failedToUpdateTargetBranch",
            "Failed to update target branch.",
          ),
          { featureId },
        ),
    },
  });
  const differs = target !== null && localTargetBranchName(target) !== localTargetBranchName(base);
  return (
    <BranchMenuRow label={t("workspace.git.branchMenu.createdFrom", "Created from")}>
      <span className="min-w-0 font-mono wrap-anywhere">{base}</span>
      {branch && differs && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="phone:h-11 phone:px-3"
          disabled={isPending}
          onClick={() =>
            mutate({ id: featureId, data: { target_branch: base, branch: branch.name } })
          }
        >
          {isPending && <Loader2Icon className="animate-spin" />}
          {t("workspace.git.branchMenu.useAsTarget", "Use as target")}
        </Button>
      )}
    </BranchMenuRow>
  );
}

export function PullRequestRow({ entry }: { entry: ThreadPr }): ReactElement {
  const { t } = useUiTranslation();
  const { pr } = entry;
  return (
    <BranchMenuRow label={pr.pr_label}>
      <button
        type="button"
        data-branch-menu-pr
        onClick={() => void openPullRequestExternally(pr)}
        aria-label={t("workspace.git.threadBranchRow.openLabel", "Open {{label}}", {
          label: `#${pr.number} ${pr.title}`,
        })}
        className={cn(BRANCH_MENU_BUTTON_CLASS, "-mx-1.5 max-w-full px-1.5 py-1 hover:bg-accent")}
      >
        <PrToneDot health={entry} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate" title={pr.title}>
            <span className="font-mono text-muted-foreground tabular-nums">#{pr.number}</span>{" "}
            {pr.title}
          </span>
          <span className="flex flex-wrap gap-x-1.5 text-muted-foreground">
            {prStatusFacts(entry).map((fact) => (
              <span key={fact.label} className={TONE_TEXT[fact.tone]}>
                {fact.label}
              </span>
            ))}
          </span>
        </span>
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </button>
    </BranchMenuRow>
  );
}
