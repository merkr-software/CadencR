import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  TargetIcon,
  type LucideIcon,
} from "lucide-react";

import type { BranchMenuView } from "@/components/branch-menu/BranchMenu";
import { BranchMenuContent } from "@/components/branch-menu/BranchMenuContent";
import { DETACHED_HEAD } from "@/components/branch-menu/thread-branches";
import { useBranchSummary } from "@/components/branch-menu/use-branch-summary";
import { missingSummary, WorktreeStatusBadge } from "@/components/branch-menu/WorktreeStatusBadge";
import { CopyButton } from "@/components/CopyButton";
import { attachProposalLabel } from "@/components/git-actions/pull-request/pullRequestLabels";
import { PHONE_SHEET_ROW_CLASS } from "@/components/PhoneSheet";
import { AdaptivePopover, AdaptivePopoverTrigger } from "@/components/PhoneSheetMenu";
import { prStatusLabel, PrToneDot } from "@/components/PrStatusIndicators";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openPullRequestExternally } from "@/lib/pr-merge";
import type { ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";

interface PhoneBranchSectionProps {
  featureId: number;
  projectId: number;
  worktree: WorktreeSetupState | null;
}

/**
 * What the desktop header's branch line says, one row each for the phone's
 * conversation sheet: the branch checked out, its target, its pull request and
 * the worktree. A row opens the branch menu on what it names.
 */
export function PhoneBranchSection(props: PhoneBranchSectionProps): ReactElement {
  const { featureId, worktree } = props;
  const { t } = useUiTranslation();
  const summary = useBranchSummary(featureId, worktree);
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const { name, branch, target, pr, others } = summary;
  const missing = worktree?.status === "removed" ? missingSummary(worktree.branchExists, t) : null;
  return (
    <div className="flex flex-col">
      {name && (
        <div className="flex min-w-0 items-center gap-1">
          <MenuRow
            {...props}
            Icon={GitBranchIcon}
            trailing={others.length > 0 && <span className="font-mono">+{others.length}</span>}
          >
            <span className="font-mono wrap-anywhere">{name}</span>
          </MenuRow>
          {name !== DETACHED_HEAD && (
            <CopyButton
              text={name}
              label={t("conversation.worktreeSetupHeader.copyBranchName", "Copy branch name")}
              copiedLabel={t(
                "conversation.worktreeSetupHeader.copiedBranchName",
                "Copied branch name",
              )}
              iconClassName="size-4"
              className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-accent"
            />
          )}
        </div>
      )}
      {branch && (
        <MenuRow
          {...props}
          Icon={TargetIcon}
          view={{ kind: "target", branch }}
          hint={t("workspace.git.branchMenu.targetBranch", "Target branch")}
          trailing={t("workspace.git.branchMenu.change", "Change")}
        >
          <span className="font-mono wrap-anywhere">
            {target ?? t("workspace.git.threadBranchRow.defaultTarget", "default target")}
          </span>
        </MenuRow>
      )}
      {pr ? (
        <PullRequestRow entry={pr} />
      ) : (
        snapshot?.has_remote && (
          <MenuRow {...props} Icon={GitPullRequestIcon} view={{ kind: "link-pr" }}>
            {attachProposalLabel(snapshot.action_label, t)}
          </MenuRow>
        )
      )}
      {worktree && (
        <MenuRow
          {...props}
          Icon={FolderGit2Icon}
          view={{ kind: "setup" }}
          hint={missing}
          hintClassName="text-destructive"
          trailing={<WorktreeStatusBadge status={worktree.status} place={worktree.place} />}
        >
          {t("workspace.git.branchMenu.worktree", "Worktree")}
        </MenuRow>
      )}
    </div>
  );
}

/** A row that opens the branch menu, on its first page or straight on `view`. */
function MenuRow({
  featureId,
  projectId,
  worktree,
  Icon,
  view,
  hint,
  hintClassName,
  trailing,
  children,
}: PhoneBranchSectionProps & {
  Icon: LucideIcon;
  view?: BranchMenuView;
  /** What the row's value is, under it. */
  hint?: string | null;
  hintClassName?: string;
  trailing?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <AdaptivePopover open={open} onOpenChange={setOpen}>
      <AdaptivePopoverTrigger asChild>
        <button
          type="button"
          data-phone-branch-row={view?.kind ?? "home"}
          className={cn(PHONE_SHEET_ROW_CLASS, "min-w-0 flex-1 py-1.5")}
        >
          <Icon className="size-4 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col">
            {children}
            {hint && (
              <span className={cn("text-xs text-muted-foreground", hintClassName)}>{hint}</span>
            )}
          </span>
          {trailing && <span className="shrink-0 text-xs text-muted-foreground">{trailing}</span>}
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </AdaptivePopoverTrigger>
      <BranchMenuContent
        featureId={featureId}
        projectId={projectId}
        worktree={worktree}
        initialView={view}
        onClose={close}
      />
    </AdaptivePopover>
  );
}

function PullRequestRow({ entry }: { entry: ThreadPr }): ReactElement {
  return (
    <button
      type="button"
      data-phone-branch-row="pr"
      className={cn(PHONE_SHEET_ROW_CLASS, "py-1.5")}
      onClick={() => void openPullRequestExternally(entry.pr)}
    >
      <GitPullRequestIcon className="size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{entry.pr.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <PrToneDot health={entry} />
          <span className="truncate">{prStatusLabel(entry)}</span>
        </span>
      </span>
      <ExternalLinkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
