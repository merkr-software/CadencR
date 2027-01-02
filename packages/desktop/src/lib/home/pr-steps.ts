import type {
  GitStatusSnapshot,
  PrAutopilot,
  PrMergeStatus,
  PrStatusSnapshot,
} from "@/api/generated";
import type { PrIndicatorTone } from "@/components/PrStatusIndicators";
import { prAction } from "@/lib/next-actions";
import { readinessTone } from "@/lib/pr-merge";
import { isOpenPr, threadPrs, type ThreadPr } from "@/lib/thread-prs";

/**
 * What stands between an open pull request and its merge, in the order to deal
 * with it: what the user can act on, then what only time or a reviewer clears
 * (`checks`, `approval`), then the merge itself.
 */
export type PrStepKind =
  | "resolve_conflicts"
  | "push"
  | "fix_ci"
  | "address_review"
  | "update"
  | "mark_ready"
  | "checks"
  | "approval"
  | "merge";

/** What the pull request's status leaves out. */
export interface PrStepFacts {
  /** Commits of its branch the forge has not seen; zero for a branch not checked out. */
  unpushed: number;
  /** The target's rules, once the forge has said how they apply. */
  merge: PrMergeStatus | undefined;
}

/**
 * The steps left, the first one being the next. Unpushed commits come before
 * the checks and the review they may already answer.
 */
export function prSteps(entry: ThreadPr, { unpushed, merge }: PrStepFacts): PrStepKind[] {
  const { pr, ci } = entry;
  const changesRequested = pr.review_state === "changes_requested";
  const waitsForApproval = pr.review_state === "pending" || merge?.approvals.satisfied === false;
  const steps: [PrStepKind, boolean][] = [
    ["resolve_conflicts", merge?.readiness === "conflicts"],
    ["push", unpushed > 0],
    ["fix_ci", ci?.state === "failing"],
    ["address_review", changesRequested || (entry.unresolved_threads ?? 0) > 0],
    ["update", merge?.readiness === "behind"],
    ["mark_ready", pr.state === "draft"],
    ["checks", ci?.state === "running"],
    // Its reviewer has spoken: the next word is the user's.
    ["approval", waitsForApproval && !changesRequested],
  ];
  const left = steps.filter(([, applies]) => applies).map(([kind]) => kind);
  return left.length === 0 || canActOnMerge(merge) ? [...left, "merge"] : left;
}

/** The forge offers something about the merge: asking for it, or taking that back. */
function canActOnMerge(merge: PrMergeStatus | undefined): boolean {
  return merge != null && (merge.actions.length > 0 || merge.cancellable);
}

/** Not ready, and nothing already set to merge it once it is. */
export function isHeldMerge(merge: PrMergeStatus | undefined): boolean {
  return merge != null && merge.readiness !== "ready" && !merge.auto_merge && !merge.queue_entry;
}

/** Whether a step is the user's to take, rather than one to wait for. */
export function isUserStep(kind: PrStepKind, merge: PrMergeStatus | undefined): boolean {
  if (kind === "checks" || kind === "approval") return false;
  return kind !== "merge" || (merge?.actions.length ?? 0) > 0;
}

export function prStepTone(
  kind: PrStepKind,
  { pr }: ThreadPr,
  merge: PrMergeStatus | undefined,
): PrIndicatorTone {
  switch (kind) {
    case "resolve_conflicts":
    case "fix_ci":
      return "danger";
    case "address_review":
      return pr.review_state === "changes_requested" ? "blocked" : "unresolved";
    case "push":
    case "mark_ready":
      return "ready";
    case "update":
    case "checks":
    case "approval":
      return "blocked";
    case "merge":
      return merge ? readinessTone(merge) : "neutral";
  }
}

/**
 * The open pull request to talk about first: the one "For me" names in the
 * sidebar, else the current branch's, else the first of the others.
 */
export function leadPr(
  snapshot: PrStatusSnapshot | undefined,
  autopilot?: PrAutopilot,
): ThreadPr | undefined {
  const open = threadPrs(snapshot).filter(({ pr }) => isOpenPr(pr));
  const asked = prAction(snapshot, autopilot)?.pr.number;
  return open.find(({ pr }) => pr.number === asked) ?? open[0];
}

/**
 * Whether the branch has commits to open a pull request for; undefined until
 * the forge has said what it already has (it may not answer: no network).
 */
export function canPropose(
  git: GitStatusSnapshot,
  snapshot: PrStatusSnapshot | undefined,
): boolean | undefined {
  if (!git.has_remote || git.ahead_of_target === 0) return false;
  return !snapshot || (snapshot.unreachable && !snapshot.pr) ? undefined : true;
}
