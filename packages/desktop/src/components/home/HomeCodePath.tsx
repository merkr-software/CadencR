import type { ReactElement } from "react";
import { ChevronRightIcon } from "lucide-react";
import type { GitStatusSnapshot } from "@/api/generated";
import type { GitViewMode } from "@/components/diff/GitTabToggle";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { DiffFileView } from "@/stores/view-request-store";
import { HOME_INDENT_CLASS } from "./home-row";

interface Step {
  view: GitViewMode;
  count: number;
  label: string;
  /** The Git tab's color for it. */
  tone: string;
}

/**
 * What the work still has to go through to reach its target, left to right:
 * files to commit, commits to push, commits the target does not have, each in
 * the Git tab's color. A step with nothing in it goes unsaid, and so does the
 * one the figures above already count. Each leads to the view where it is done.
 */
export function HomeCodePath({
  snapshot,
  view: figures,
  onOpen,
}: {
  snapshot: GitStatusSnapshot;
  /** What the figures above compare. */
  view: DiffFileView;
  onOpen: (view: GitViewMode) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const steps: Step[] = [
    {
      view: "uncommitted" as const,
      count: snapshot.uncommitted_count,
      label: t("workspace.home.changes.toCommit", "to commit"),
      tone: "text-[var(--acc-yellow)]",
    },
    {
      view: "graph" as const,
      count: snapshot.ahead_of_remote,
      label: t("workspace.home.changes.toPush", "to push"),
      tone: "text-[var(--acc-orange)]",
    },
    {
      view: "vs-target" as const,
      count: snapshot.ahead_of_target,
      label: t("workspace.home.changes.aheadOf", "ahead of {{branch}}", {
        branch: snapshot.target_branch,
      }),
      tone: "text-[var(--chip-blue-fg)]",
    },
  ].filter(({ view, count }) => count > 0 && !(view === figures && view === "uncommitted"));
  if (steps.length === 0) return null;
  return (
    <ol className={cn(HOME_INDENT_CLASS, "flex flex-wrap items-center gap-x-1.5 pt-1")}>
      {steps.map(({ view, count, label, tone }, index) => (
        <li key={view} className="flex min-w-0 items-center gap-x-1.5">
          {index > 0 && (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
          )}
          <button
            type="button"
            data-home-step={view}
            onClick={() => onOpen(view)}
            className="-mx-1.5 flex min-h-7 min-w-0 items-baseline gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring phone:min-h-11 phone:items-center"
          >
            <span className={cn("text-[13px] font-semibold tabular-nums", tone)}>{count}</span>
            <span className="truncate">{label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
