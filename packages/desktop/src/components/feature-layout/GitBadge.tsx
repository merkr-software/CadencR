import { type UiTranslator, translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import { cn } from "@/lib/utils";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";

/**
 * Tab badge surfacing the live git state: a mark and a number, whose color says
 * what the next action is.
 *
 *   yellow `●N`  — N files modified locally, **commit** them
 *   orange `↑N`  — N commits made, not yet **pushed**
 *   blue `↑N`    — N commits pushed, ahead of target → open **PR / MR**
 *
 * The alphabet is short, so the tab's tooltip spells the state out
 * (`GitBadgeDetails`), and the tab's name does too for a screen reader. The
 * branch is not repeated here: the top bar names it.
 *
 * All counts come from `useGitStatusStore`, populated by the backend
 * watcher via WS. Per `no-optimistic-updates.md`, this badge never
 * computes derived state locally — it just renders what the snapshot
 * says.
 */
export const GitBadge = memo(function GitBadge({
  featureId,
}: {
  featureId: number;
}): ReactElement | null {
  const indicator = useGitIndicator(featureId);
  if (!indicator) return null;
  return (
    <span
      data-tab-git-indicator
      className={cn(
        "inline-flex items-center gap-1 text-[11.5px] font-semibold leading-none tabular-nums",
        indicator.colorClass,
      )}
    >
      {indicator.glyph === "●" ? (
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
      ) : (
        <span aria-hidden>{indicator.glyph}</span>
      )}
      <span aria-hidden>{indicator.count}</span>
      <span className="sr-only">, {indicator.tooltip}</span>
    </span>
  );
});

/** What the badge means, in the tab's tooltip. */
export const GitBadgeDetails = memo(function GitBadgeDetails({
  featureId,
}: {
  featureId: number;
}): ReactElement | null {
  const indicator = useGitIndicator(featureId);
  return indicator ? <span>{indicator.tooltip}</span> : null;
});

/**
 * The phone tab bar's Git badge: the same indicator as `GitBadge`, as a small pill on the tab's icon. Its explanation is read out
 * with the tab's name, since a finger has no hover.
 */
export const GitBarBadge = memo(function GitBarBadge({
  featureId,
}: {
  featureId: number;
}): ReactElement | null {
  const indicator = useGitIndicator(featureId);
  if (!indicator) return null;
  return (
    <span
      data-git-bar-badge
      title={indicator.tooltip}
      className={`rounded-[var(--radius-pill)] bg-background px-1 text-[10px] font-semibold leading-4 tabular-nums ${indicator.colorClass}`}
    >
      <span aria-hidden>
        {indicator.glyph}
        {indicator.count}
      </span>
      <span className="sr-only">, {indicator.tooltip}</span>
    </span>
  );
});

/**
 * The feature's Git indicator, from the live snapshot (or the
 * one a conversation shown again keeps while it reads the status again).
 * Narrow selectors, so a badge re-renders only when its own feature's counts
 * change (per frontend-performance.md), not on other features' updates.
 */
function useGitIndicator(featureId: number): IndicatorState | null {
  const { t } = useUiTranslation();
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const hasOpenPr = usePrStatusStore(selectPrStatus(featureId))?.pr != null;
  return pickIndicator(
    {
      uncommitted: snapshot?.uncommitted_count ?? 0,
      aheadOfRemote: snapshot?.ahead_of_remote ?? 0,
      aheadOfTarget: snapshot?.ahead_of_target ?? 0,
      targetBranch: snapshot?.target_branch ?? null,
      hasOpenPr,
    },
    t,
  );
}

export interface IndicatorState {
  /** Single-character prefix — `●` for files, `↑` for commits ahead. */
  glyph: string;
  count: number;
  /** Tailwind color utility — encodes the urgency at a glance. */
  colorClass: string;
  /** Plain-text explanation shown on hover. */
  tooltip: string;
}

/**
 * Three-way priority:
 *   1. Uncommitted files trump everything (you can't push or open a PR
 *      with unstaged work, surface that first).
 *   2. Then "committed but not pushed" (`ahead_of_remote`).
 *   3. Then "pushed but not merged" (`ahead_of_target`) — the steady-
 *      state during code review.
 * Returns `null` when nothing is actionable (clean tree, all merged).
 *
 * Exported for unit tests — every transition has at least one case in
 * `GitBadge.test.tsx` so the state machine doesn't silently drift.
 */
export function pickIndicator(
  args: {
    uncommitted: number;
    aheadOfRemote: number;
    aheadOfTarget: number;
    targetBranch: string | null;
    hasOpenPr?: boolean;
  },
  t: UiTranslator = translateUi,
): IndicatorState | null {
  const { uncommitted, aheadOfRemote, aheadOfTarget, targetBranch, hasOpenPr = false } = args;

  if (uncommitted > 0) {
    return {
      glyph: "●",
      count: uncommitted,
      colorClass: "text-[var(--acc-yellow)]",
      tooltip: t("workspace.tools.gitBadge.uncommittedFiles", {
        count: uncommitted,
        defaultValue_one: "{{count}} uncommitted file",
        defaultValue_other: "{{count}} uncommitted files",
      }),
    };
  }
  if (aheadOfRemote > 0) {
    return {
      glyph: "↑",
      count: aheadOfRemote,
      // Orange sits between yellow (commit) and blue (PR) — same arrow
      // glyph as the PR-ready state, color is what tells the two apart.
      colorClass: "text-[var(--acc-orange)]",
      tooltip: t("workspace.tools.gitBadge.unpushedCommits", {
        count: aheadOfRemote,
        defaultValue_one: "{{count}} commit not pushed yet",
        defaultValue_other: "{{count}} commits not pushed yet",
      }),
    };
  }
  if (aheadOfTarget > 0 && !hasOpenPr) {
    return {
      glyph: "↑",
      count: aheadOfTarget,
      colorClass: "text-[var(--chip-blue-fg)]",
      tooltip: targetBranch
        ? t("workspace.tools.gitBadge.commitsReadyForPr", {
            count: aheadOfTarget,
            targetBranch,
            defaultValue_one:
              "{{count}} commit pushed, ahead of {{targetBranch}} — ready to open a pull request",
            defaultValue_other:
              "{{count}} commits pushed, ahead of {{targetBranch}} — ready to open a pull request",
          })
        : t("workspace.tools.gitBadge.commitsAheadOfTarget", {
            count: aheadOfTarget,
            defaultValue_one: "{{count}} commit pushed, ahead of target",
            defaultValue_other: "{{count}} commits pushed, ahead of target",
          }),
    };
  }
  return null;
}
