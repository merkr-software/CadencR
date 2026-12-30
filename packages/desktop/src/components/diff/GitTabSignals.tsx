import type { ReactElement } from "react";
import { PR_ICON_STYLE, PR_TONE_DOT, type PrIndicatorTone } from "@/components/PrStatusIndicators";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/**
 * The Changes view's count, spelled out. Conflicts outrank the total: an
 * unmerged path is the one working-tree state that stops everything else, and a
 * developer who sees only "8" walks into it.
 *
 * "Changes", not "files": the backend sums staged + unstaged + untracked, and a
 * partially staged path lands in two of those (`FileStageState::Both`), so the
 * number can exceed the row count of the list it sits above. Conflicts are
 * counted as a set of paths, so that count really is files.
 */
export function changesStatusLabel(
  uncommittedCount: number | undefined,
  conflictCount: number,
  t: UiTranslator,
): string | undefined {
  if (conflictCount > 0)
    return t("workspace.git.gitTabToggle.conflictCount", "{{count, number}} conflicted files", {
      count: conflictCount,
      defaultValue_one: "{{count, number}} conflicted file",
    });
  if (!uncommittedCount) return undefined;
  return t("workspace.git.gitTabToggle.uncommittedCount", "{{count, number}} uncommitted changes", {
    count: uncommittedCount,
    defaultValue_one: "{{count, number}} uncommitted change",
  });
}

export function ChangesCount({
  uncommittedCount,
  conflictCount,
}: {
  uncommittedCount: number | undefined;
  conflictCount: number;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const conflicted = conflictCount > 0;
  if (!conflicted && !uncommittedCount) return null;
  return (
    <span
      className={cn(
        "shrink-0 text-[11px] tabular-nums",
        conflicted ? "font-semibold text-[var(--acc-red)]" : "font-normal text-muted-foreground",
      )}
      title={changesStatusLabel(uncommittedCount, conflictCount, t)}
    >
      {conflicted ? conflictCount : uncommittedCount}
    </span>
  );
}

/**
 * The proposal's health, as one dot. Attention (something moved while the user
 * was in another view) rings the dot rather than replacing it: the two answer
 * different questions.
 */
export function PrTabSignal({
  tone,
  attention,
  hasPr,
}: {
  tone: PrIndicatorTone;
  attention: boolean;
  hasPr: boolean;
}): ReactElement | null {
  if (!hasPr && !attention) return null;
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        hasPr ? PR_TONE_DOT[tone] : "bg-[var(--acc-orange)]",
        attention && "ring-2 ring-[var(--acc-orange)]/45",
      )}
      aria-hidden
    />
  );
}

/** "+N" for the conversation's other open proposals, in the most urgent one's tone. */
export function PrOthersCount({
  count,
  tone,
}: {
  count: number;
  tone: PrIndicatorTone;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (count <= 0) return null;
  return (
    <span
      data-pr-tab-others
      className={cn("shrink-0 text-[11px] font-normal tabular-nums", PR_ICON_STYLE[tone])}
      title={t(
        "workspace.git.gitTabToggle.otherBranches",
        "{{count, number}} more on this conversation's other branches",
        { count },
      )}
    >
      +{count}
    </span>
  );
}
