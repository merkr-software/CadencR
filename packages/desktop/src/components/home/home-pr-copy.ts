import type { PrMergeStatus } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { PrMergeStatusQuery } from "@/hooks/usePrMergeStatus";
import { isHeldMerge, type PrStepKind } from "@/lib/home/pr-steps";
import { approvalsSummary, mergeDetail, mergeHeadline } from "@/lib/pr-merge";
import type { ThreadPr } from "@/lib/thread-prs";
import { prReviewFact, prThreadsFact } from "@/components/PrStatusIndicators";
import { checkSummary } from "@/components/PrStatusBandChecks";

/** What a step's words are made of. */
export interface PrStepSubject {
  entry: ThreadPr;
  unpushed: number;
  merge: PrMergeStatusQuery;
}

interface PrStepCopy {
  title: string;
  detail: string | null;
}

/**
 * A step in words: what to do, then what it is about. After other steps
 * (`later`), a merge does not say again that they hold it.
 */
export function prStepCopy(
  kind: PrStepKind,
  { entry, unpushed, merge }: PrStepSubject,
  t: UiTranslator,
  later = false,
): PrStepCopy {
  const { pr, ci } = entry;
  const branch = pr.target_branch;
  switch (kind) {
    case "resolve_conflicts":
      return {
        title: t("workspace.home.pullRequests.resolveConflicts", "Resolve conflicts"),
        detail: t("workspace.home.pullRequests.conflictsWith", "Conflicts with {{branch}}", {
          branch,
        }),
      };
    case "push":
      return {
        title: t("workspace.home.pullRequests.push", "Push {{count, number}} commits", {
          count: unpushed,
          defaultValue_one: "Push {{count, number}} commit",
        }),
        detail: t("workspace.home.pullRequests.notPushed", "Not on the remote yet"),
      };
    case "fix_ci":
      return {
        title: t("sidebar.nextAction.fixCi", "Fix CI"),
        detail: ci ? checkSummary(ci.state, ci.checks, t) : null,
      };
    case "address_review":
      return {
        title: t("sidebar.nextAction.addressReview", "Address review"),
        detail: reviewDetail(entry),
      };
    case "update":
      return {
        title: t("workspace.git.updateBranchDialog.updateBranch", "Update branch"),
        detail: t("workspace.home.pullRequests.behind", "Out of date with {{branch}}", { branch }),
      };
    case "mark_ready":
      return {
        title: t("workspace.home.pullRequests.markReady", "Mark ready for review"),
        detail: t("workspace.home.pullRequests.stillDraft", "Still a draft"),
      };
    case "checks":
      return {
        title: t("workspace.home.pullRequests.checksRunning", "Checks running"),
        detail: checksDone(entry, t),
      };
    case "approval":
      return {
        title: t("workspace.home.pullRequests.waitingForReview", "Waiting for review"),
        detail: approvalDetail(merge.status, t),
      };
    case "merge":
      if (!later) return mergeCopy(entry, merge, t);
      return {
        title:
          merge.status && !isHeldMerge(merge.status)
            ? mergeHeadline(merge.status, t)
            : t("sidebar.nextAction.merge", "Merge"),
        detail: null,
      };
  }
}

/** The threads to answer; that changes were asked for only when no thread says which. */
function reviewDetail({ pr, unresolved_threads }: ThreadPr): string | null {
  return (prThreadsFact(unresolved_threads) ?? prReviewFact(pr))?.label ?? null;
}

/** Who is still to answer; how many did is with their faces, at the end of the line. */
function approvalDetail(status: PrMergeStatus | undefined, t: UiTranslator): string | null {
  if (!status) return null;
  const { reviewers } = status.approvals;
  if (reviewers.length === 0) return approvalsSummary(status.approvals, t);
  const pending = reviewers.filter(({ decision }) => decision === "pending");
  return pending.map(({ user }) => user.display_name ?? user.username).join(", ") || null;
}

function checksDone({ ci }: ThreadPr, t: UiTranslator): string | null {
  const checks = ci?.checks ?? [];
  if (checks.length === 0) return null;
  return t(
    "workspace.home.pullRequests.checksDone",
    "{{done, number}} of {{total, number}} finished",
    {
      done: checks.filter((check) => check.state !== "running").length,
      total: checks.length,
    },
  );
}

function mergeCopy(
  { pr }: ThreadPr,
  { status, isLoading, errorMessage }: PrMergeStatusQuery,
  t: UiTranslator,
): PrStepCopy {
  if (!status) {
    if (errorMessage) {
      return { title: t("sidebar.nextAction.merge", "Merge"), detail: errorMessage };
    }
    return {
      title: isLoading
        ? t("workspace.git.prMergeBar.checkingMergeStatus", "Checking merge status…")
        : t("sidebar.nextAction.merge", "Merge"),
      detail: null,
    };
  }
  return {
    title: mergeHeadline(status, t),
    detail:
      mergeDetail(status, t) ||
      t("workspace.home.pullRequests.into", "Into {{branch}}", { branch: pr.target_branch }),
  };
}
