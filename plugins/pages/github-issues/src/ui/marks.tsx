import type { ReactElement } from "react";
import {
  CircleCheck,
  CircleDot,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
} from "lucide-react";
import type { CiState, PluginIssueLabel, PluginIssueState, PrState } from "@cadencr/tab-sdk/api";
import { cn } from "@cadencr/tab-kit";

type Icon = typeof CircleDot;

const CHECKS: Record<Exclude<CiState, "none">, { icon: Icon; name: string; className: string }> = {
  passing: { icon: CircleCheck, name: "Checks passed", className: "text-acc-green" },
  failing: { icon: CircleX, name: "Checks failed", className: "text-destructive" },
  running: { icon: LoaderCircle, name: "Checks running", className: "text-acc-yellow" },
};

/** Its shape says it too, not only its color. */
export function ChecksMark({
  state,
  className,
}: {
  state: CiState;
  className?: string;
}): ReactElement | null {
  if (state === "none") return null;
  const { icon: Icon, name, className: color } = CHECKS[state];
  return (
    <span title={name} className={cn("inline-flex shrink-0", color, className)}>
      <Icon
        aria-label={name}
        className={cn("size-4", state === "running" && "motion-safe:animate-spin")}
      />
    </span>
  );
}

const PULLS: Record<PrState, { icon: Icon; name: string; className: string }> = {
  open: { icon: GitPullRequest, name: "Open", className: "text-acc-green" },
  draft: { icon: GitPullRequestDraft, name: "Draft", className: "text-muted-foreground" },
  merged: { icon: GitMerge, name: "Merged", className: "text-acc-purple" },
  closed: { icon: GitPullRequestClosed, name: "Closed", className: "text-destructive" },
};
const ISSUES: Record<PluginIssueState, { icon: Icon; name: string; className: string }> = {
  open: { icon: CircleDot, name: "Open", className: "text-acc-green" },
  closed: { icon: CircleCheck, name: "Closed", className: "text-acc-purple" },
};

export const pullMark = (state: PrState): (typeof PULLS)[PrState] => PULLS[state];
export const issueMark = (state: PluginIssueState): (typeof ISSUES)[PluginIssueState] =>
  ISSUES[state];

/** What state it is in, in words. */
export function StatePill({
  mark: { icon: Icon, name, className },
}: {
  mark: { icon: Icon; name: string; className: string };
}): ReactElement {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border bg-card pr-2.5 pl-2 text-xs font-medium">
      <Icon aria-hidden className={cn("size-3.5", className)} />
      {name}
    </span>
  );
}

/** GitHub's own color, as a dot: the name stays readable in every theme. */
export function Label({ label }: { label: PluginIssueLabel }): ReactElement {
  const color = /^[0-9a-f]{6}$/i.test(label.color ?? "") ? `#${label.color}` : undefined;
  return (
    <span className="inline-flex h-5 max-w-40 shrink-0 items-center gap-1.5 rounded-full border border-border px-2 text-[11px] text-muted-foreground">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-muted-foreground"
        style={color ? { backgroundColor: color } : undefined}
      />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

/** How much changed. */
export function DiffSize({
  additions,
  deletions,
  className,
}: {
  additions: number;
  deletions: number;
  className?: string;
}): ReactElement {
  return (
    <span
      className={cn("inline-flex shrink-0 gap-1.5 text-xs tabular-nums", className)}
      aria-label={`${additions} lines added, ${deletions} removed`}
    >
      <span className="text-numstat-add-fg">+{additions}</span>
      <span className="text-numstat-del-fg">−{deletions}</span>
    </span>
  );
}
