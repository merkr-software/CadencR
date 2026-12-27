import type { ReactElement } from "react";
import type { SessionGoal } from "@/api/generated";
import { formatCompactTokens, formatShare } from "@/components/usage/usage-chart-palette";
import { formatExactNumber } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatTurnDuration } from "@/lib/turn-clock";
import { cn } from "@/lib/utils";

/** What the goal has used. A share only when it has a budget to be a share of. */
export function GoalUsage({
  goal,
  className,
}: {
  goal: SessionGoal;
  className?: string;
}): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const { tokens_used: tokens, token_budget: budget, time_used_seconds: seconds } = goal;
  const time = seconds == null ? null : formatTurnDuration(seconds * 1_000);
  if (tokens == null && time == null) return null;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-2 text-muted-foreground tabular-nums",
        className,
      )}
    >
      {tokens != null && budget != null && (
        <GoalBudget used={tokens} budget={budget} locale={i18n.language} />
      )}
      {tokens != null && budget == null && (
        <span>
          {t("goal.usage.tokens", "{{tokens}} tokens", {
            tokens: formatCompactTokens(tokens, i18n.language),
          })}
        </span>
      )}
      {time && <span title={t("goal.usage.time", "Time spent on the goal")}>{time}</span>}
    </span>
  );
}

function GoalBudget({
  used,
  budget,
  locale,
}: {
  used: number;
  budget: number;
  locale: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const share = formatShare(used, budget, locale);
  const figures = t("goal.usage.ofBudget", "{{used}} of {{budget}} tokens", {
    used: formatExactNumber(used, locale),
    budget: formatExactNumber(budget, locale),
  });
  return (
    <span className="flex items-center gap-1.5" title={figures}>
      {t("goal.usage.budget", "Budget")}
      <span
        role="meter"
        aria-label={t("goal.usage.budget", "Budget")}
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={Math.min(used, budget)}
        aria-valuetext={`${share} (${figures})`}
        className="h-1 w-14 overflow-hidden rounded-full bg-foreground/10"
      >
        <span
          className="block h-full rounded-full bg-[color:var(--stack-tone)]"
          style={{ width: `${Math.min(1, used / budget) * 100}%` }}
        />
      </span>
      {share}
    </span>
  );
}
