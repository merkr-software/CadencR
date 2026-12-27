import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
/**
 * Header chip naming the branch checked out in the conversation's directory —
 * always the live checkout, even when it is not one of the conversation's
 * branches (then muted, with no pull-request dot). A click opens
 * `ThreadBranchesPanel`: every branch of the conversation, each with its
 * target and pull request — the target used to sit in the chip itself
 * (`current → target`), which spent header width on what is only sometimes
 * needed.
 *
 * - Reads through narrow store selectors, memoized so other features pushing
 *   status updates don't trigger re-renders here.
 * - Click-only. `⌘B` is owned globally by the sidebar toggle; the panel
 *   intentionally has no hotkey so the two don't collide inside a feature
 *   workspace.
 */
import { memo, useState, type ReactElement } from "react";
import { GitBranch } from "lucide-react";

import { prIndicatorTone, PrToneDot } from "@/components/PrStatusIndicators";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { otherOpenPrs, prForBranch, threadPrs, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import { BRANCH_NAME_CLASS } from "./BranchPickerParts";
import { checkoutOf, threadBranchesOf, type ThreadCheckout } from "./thread-branches";
import { ThreadBranchesPanel } from "./ThreadBranchesPanel";

interface BranchChipProps {
  featureId: number;
  projectId: number;
  /** `row`: a full-width 44px row of a phone sheet, a long name wrapped so it shows whole. */
  variant?: "chip" | "row";
}

export const BranchChip = memo(function BranchChip({
  featureId,
  projectId,
  variant = "chip",
}: BranchChipProps): ReactElement | null {
  const { t } = useUiTranslation();
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const prStatus = usePrStatusStore(selectPrStatus(featureId));
  const [open, setOpen] = useState(false);

  const branches = snapshot ? threadBranchesOf(snapshot) : [];
  const checkout = snapshot ? checkoutOf(snapshot, branches) : undefined;
  if (!snapshot || !checkout) {
    // No snapshot yet, or a degraded one (worktree path doesn't exist on
    // disk). Render a placeholder so the chip slot is visible rather than
    // collapsed — "—" is enough to signal "not available right now".
    return (
      <div className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <GitBranch className="size-3" />
        <span>—</span>
      </div>
    );
  }

  const prs = threadPrs(prStatus);
  const checkoutPr = checkout.branch ? prForBranch(prs, checkout.branch) : undefined;
  const others = branches.filter((branch) => branch.name !== checkout.name).length;
  return (
    <AdaptivePopover open={open} onOpenChange={setOpen}>
      <AdaptivePopoverTrigger asChild>
        <button
          type="button"
          data-branch-chip
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-accent",
            variant === "row" && "min-h-11 w-full gap-2 px-2 text-left text-sm",
          )}
          title={chipTitle(checkout, t)}
          aria-label={t(
            "workspace.git.branchChip.branchBranchCountInThisConversation",
            "Branch {{branch}}, {{count, number}} in this conversation",
            { branch: checkout.name, count: branches.length },
          )}
        >
          <GitBranch className="size-3 shrink-0 text-muted-foreground" />
          <span
            className={cn(
              variant === "chip" ? "max-w-[160px] truncate font-mono" : BRANCH_NAME_CLASS,
              !checkout.branch && "text-muted-foreground",
            )}
          >
            {checkout.name}
          </span>
          {checkoutPr && <PrToneDot health={checkoutPr} data-branch-chip-pr />}
          <OtherBranchesCount count={others} prs={prs} shown={checkoutPr} />
        </button>
      </AdaptivePopoverTrigger>
      <AdaptivePopoverContent
        className="w-[26rem] max-w-[calc(100vw-2rem)] p-0"
        align="end"
        onOpenAutoFocus={focusCurrentTarget}
        sheetTitle={t(
          "workspace.git.threadBranchesPanel.conversationBranches",
          "Conversation branches",
        )}
      >
        <ThreadBranchesPanel featureId={featureId} projectId={projectId} snapshot={snapshot} />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
});

/**
 * Land on the current branch's target, not on the first focusable control:
 * that is the row's unlink button, one stray Enter away from removing it.
 */
function focusCurrentTarget(event: Event): void {
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) return;
  const target = content.querySelector<HTMLElement>("[data-thread-branch-target]");
  if (!target) return;
  event.preventDefault();
  target.focus();
}

function chipTitle({ name, branch }: ThreadCheckout, t: UiTranslator): string {
  if (!branch) {
    return t(
      "workspace.git.branchChip.externalBranch",
      "{{name}} (checked out, not one of this conversation's branches)",
      { name },
    );
  }
  return branch.target_branch ? `${name} → ${branch.target_branch}` : name;
}

/**
 * "+N" for the conversation's branches besides the checkout, tinted red when one of their
 * open pull requests fails its checks — the one thing worth surfacing before
 * the panel is opened.
 */
function OtherBranchesCount({
  count,
  prs,
  shown,
}: {
  count: number;
  prs: readonly ThreadPr[];
  /** The checkout's own proposal, already carried by the dot. */
  shown: ThreadPr | undefined;
}): ReactElement | null {
  if (count <= 0) return null;
  const failing = otherOpenPrs(prs, shown).some((entry) => prIndicatorTone(entry) === "danger");
  return (
    <span
      data-branch-chip-others
      className={cn(
        "shrink-0 rounded border px-1 font-mono text-[10px] leading-4 tabular-nums",
        failing
          ? "border-[var(--acc-red)]/40 text-[var(--acc-red)]"
          : "border-border text-muted-foreground",
      )}
    >
      +{count}
    </span>
  );
}
