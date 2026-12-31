import type { ReactElement } from "react";
import { TargetIcon } from "lucide-react";
import type { SessionGoal } from "@/api/generated";
import { goalAdvice, goalNeedsAttention, goalStateLabel } from "@/components/goal/goal-copy";
import { GoalButtons } from "@/components/goal/GoalButtons";
import { GoalUsage } from "@/components/goal/GoalUsage";
import { useGoalControls } from "@/components/goal/useGoalControls";
import { useSessionGoal } from "@/components/goal/useSessionGoal";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import { HOME_INDENT_CLASS, HOME_META_CLASS } from "./home-row";
import { HOME_BLOCK_CLASS, HomeError, HomeHeading } from "./HomeSection";

const GOAL_CLASS = cn(HOME_BLOCK_CLASS, "border-t border-border/60");

/**
 * The goal the agent works towards: what it is, where it stands, what it has
 * used, and what the user can do about it.
 */
export function HomeGoal({
  featureId,
  sessionDbId,
  working,
  active,
}: {
  featureId: number;
  sessionDbId: number | null;
  working: boolean;
  active: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { goal, unread, retry } = useSessionGoal(sessionDbId, active);
  if (goal) {
    return (
      <GoalBlock
        key={goal.session_id}
        featureId={featureId}
        goal={goal}
        isAgentWorking={working}
        shortcutsEnabled={active}
      />
    );
  }
  return unread ? (
    <div className={GOAL_CLASS}>
      <HomeError
        message={t("goal.checkFailed", "Couldn't check whether this conversation has a goal.")}
        onRetry={retry}
      />
    </div>
  ) : null;
}

function GoalBlock({
  featureId,
  goal,
  isAgentWorking,
  shortcutsEnabled,
}: {
  featureId: number;
  goal: SessionGoal;
  isAgentWorking: boolean;
  shortcutsEnabled: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const controls = useGoalControls(goal, isAgentWorking, shortcutsEnabled, "home");
  const [whole, toggleWhole] = useHomeDetail(featureId, "goal");
  const attention = goalNeedsAttention(goal);
  const tone = attention ? "text-(--row-tone-waiting)" : "text-(--row-tone-unread)";
  const advice = goalAdvice(goal, controls.working, t);
  return (
    <div data-home-goal={goal.status} className={cn(GOAL_CLASS, "[--stack-tone:var(--acc-green)]")}>
      <HomeHeading
        icon={<TargetIcon className={tone} />}
        aside={<GoalButtons goal={goal} controls={controls} />}
      >
        <span className="block truncate">
          {t("goal.title", "Goal")}
          <span className={cn("ml-1.5 text-xs font-medium", tone)}>
            {goalStateLabel(goal, controls.working, t)}
          </span>
        </span>
      </HomeHeading>
      <div className={cn(HOME_INDENT_CLASS, "text-[12.5px] leading-5")}>
        <button
          type="button"
          aria-expanded={whole}
          title={whole ? undefined : goal.objective}
          onClick={toggleWhole}
          className={cn(
            "w-full rounded-sm text-left break-words text-pretty whitespace-pre-wrap text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
            !whole && "line-clamp-2",
          )}
        >
          {goal.objective}
        </button>
        {goal.note && (
          <p
            title={goal.note}
            className={cn("mt-1 break-words text-muted-foreground", !whole && "line-clamp-3")}
          >
            {goal.note}
          </p>
        )}
        {advice && <p className="mt-1 text-muted-foreground">{advice}</p>}
        <GoalUsage goal={goal} className={cn("mt-1", HOME_META_CLASS)} />
      </div>
    </div>
  );
}
