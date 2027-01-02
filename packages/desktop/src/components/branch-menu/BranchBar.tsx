/**
 * The line under a conversation's title: the branch checked out where it
 * works, always the live one, and where that branch goes. It is one button,
 * which opens everything about the branch, its target, its pull requests and
 * the worktree (`BranchMenu`).
 */
import { memo, useCallback, useState, type ReactElement } from "react";
import { ArrowRightIcon, ChevronDownIcon, FolderGit2Icon, GitBranchIcon } from "lucide-react";

import { CopyButton } from "@/components/CopyButton";
import { AdaptivePopover, AdaptivePopoverTrigger } from "@/components/PhoneSheetMenu";
import { localTargetBranchName } from "@/components/git-actions/gitUpdateSource";
import { mostUrgentTone, prStatusLabel, PrToneDot } from "@/components/PrStatusIndicators";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { useGlobalShortcutById } from "@/hooks/useShortcut";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openPullRequestExternally } from "@/lib/pr-merge";
import type { ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { BranchMenuContent } from "./BranchMenuContent";
import { DETACHED_HEAD } from "./thread-branches";
import { useBranchSummary, type BranchSummary } from "./use-branch-summary";
import { missingSummary, WorktreeStatusBadge } from "./WorktreeStatusBadge";

interface BranchBarProps {
  featureId: number;
  projectId: number;
  /** The conversation's worktree, memoized by `useWorktreeSetup`; null in the project folder. */
  worktree: WorktreeSetupState | null;
  /** Places it in the header's grid: a glyph column, then the text. */
  className?: string;
}

export const BranchBar = memo(function BranchBar({
  featureId,
  projectId,
  worktree,
  className,
}: BranchBarProps): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const summary = useBranchSummary(featureId, worktree);
  useGlobalShortcutById("branch-menu", (event) => {
    event.preventDefault();
    setOpen((shown) => !shown);
  });
  const PlaceIcon = worktree ? FolderGit2Icon : GitBranchIcon;
  const missing = worktree?.status === "removed" ? missingSummary(worktree.branchExists, t) : null;
  return (
    <div
      data-branch-bar
      className={cn(
        "grid min-h-5 min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-xs",
        className,
      )}
    >
      {/* Its negative margins keep the column as narrow as the badge it sits under. */}
      <PlaceIcon aria-hidden className="-mx-0.5 size-3.5 justify-self-center text-foreground/45" />
      {/* Short on room, the line keeps the branch and its target: the rest is in the menu. */}
      <div className="@container/branch-bar flex min-w-0 items-center gap-1.5">
        <AdaptivePopover open={open} onOpenChange={setOpen}>
          <BranchBarTrigger summary={summary} worktree={worktree} open={open} />
          <BranchMenuContent
            featureId={featureId}
            projectId={projectId}
            worktree={worktree}
            onClose={close}
          />
        </AdaptivePopover>
        {summary.name && summary.name !== DETACHED_HEAD && (
          <CopyButton
            text={summary.name}
            label={t("conversation.worktreeSetupHeader.copyBranchName", "Copy branch name")}
            copiedLabel={t(
              "conversation.worktreeSetupHeader.copiedBranchName",
              "Copied branch name",
            )}
            idleClassName="text-muted-foreground opacity-70"
            iconClassName="size-3"
            className="@max-[20rem]/branch-bar:hidden hover:text-foreground"
          />
        )}
        {summary.pr && <PullRequestMark pr={summary.pr} />}
        {/* A worktree that is ready is the rule: only the exceptions are worth a badge. */}
        {worktree && worktree.status !== "ready" && (
          <WorktreeStatusBadge status={worktree.status} place={worktree.place} />
        )}
        {missing && (
          <span className="min-w-0 truncate text-destructive" title={missing}>
            {missing}
          </span>
        )}
      </div>
    </div>
  );
});

function BranchBarTrigger({
  summary,
  worktree,
  open,
}: {
  summary: BranchSummary;
  worktree: WorktreeSetupState | null;
  open: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("branch-menu");
  const { name, target } = summary;
  // `main → origin/main` says nothing: the trunk has no way to go.
  const shownTarget = target && localTargetBranchName(target) !== name ? target : null;
  const route = name && (shownTarget ? `${name} → ${shownTarget}` : name);
  const manage = t("workspace.git.branchMenu.manage", "Branch, target and worktree");
  return (
    <ShortcutTooltip
      label={route || manage}
      keys={keys}
      alignLeft
      disabled={open}
      // The hover surface overhangs, so the name itself lines up with the title.
      className="-mx-1.5 min-w-0"
    >
      <AdaptivePopoverTrigger asChild>
        <button
          type="button"
          data-branch-menu-trigger
          aria-label={route ? `${manage}: ${route}` : manage}
          className="flex h-5 max-w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-foreground/[0.07] aria-expanded:text-foreground"
        >
          <BranchName summary={summary} worktree={worktree} />
          {shownTarget && (
            <>
              <ArrowRightIcon aria-hidden className="size-3 shrink-0 opacity-70" />
              {/* The target stays whole: a long branch name gives way first. */}
              <span data-branch-target className="max-w-40 min-w-0 truncate font-mono">
                {shownTarget}
              </span>
            </>
          )}
          <OtherBranches summary={summary} />
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-70" />
        </button>
      </AdaptivePopoverTrigger>
    </ShortcutTooltip>
  );
}

function BranchName({
  summary: { name, branch, known },
  worktree,
}: {
  summary: BranchSummary;
  worktree: WorktreeSetupState | null;
}): ReactElement {
  const { t } = useUiTranslation();
  if (name) {
    // Not one of the conversation's branches: it stays as quiet as the rest of the line.
    return (
      <span
        className={cn(
          "min-w-[4ch] shrink-[9999] truncate font-mono",
          branch && "text-foreground/85",
        )}
      >
        {name}
      </span>
    );
  }
  if (worktree) {
    return <span className="truncate">{t("workspace.git.branchMenu.worktree", "Worktree")}</span>;
  }
  return known ? <span>—</span> : <Skeleton className="h-3 w-40" />;
}

/**
 * "+N" for the conversation's other branches, in red when one of their open
 * pull requests fails its checks: worth knowing before the menu is opened.
 */
function OtherBranches({ summary }: { summary: BranchSummary }): ReactElement | null {
  const { others, otherPrs } = summary;
  if (others.length === 0) return null;
  const failing = mostUrgentTone(otherPrs) === "danger";
  return (
    <span
      data-other-branches
      className={cn(
        "shrink-0 rounded border px-1 font-mono text-[10px] leading-3.5 tabular-nums",
        failing ? "border-[var(--acc-red)]/40 text-[var(--acc-red)]" : "border-border",
      )}
    >
      +{others.length}
    </span>
  );
}

function PullRequestMark({ pr }: { pr: ThreadPr }): ReactElement {
  const { t } = useUiTranslation();
  const label = prStatusLabel(pr);
  return (
    <button
      type="button"
      data-branch-pr
      title={`${pr.pr.title}\n${label}`}
      aria-label={t("workspace.git.threadBranchRow.openLabel", "Open {{label}}", { label })}
      onClick={() => void openPullRequestExternally(pr.pr)}
      className="@max-[16rem]/branch-bar:hidden flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-1.5 font-mono text-muted-foreground tabular-nums outline-none transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <PrToneDot health={pr} />#{pr.pr.number}
    </button>
  );
}
