import { useState, type ReactElement } from "react";
import { Target } from "lucide-react";
import type { SessionGoal } from "@/api/generated";
import { StackSection } from "@/components/composer/ComposerStack";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { goalAdvice, goalNeedsAttention, goalStateLabel } from "./goal-copy";
import { GoalButtons } from "./GoalButtons";
import { GoalUsage } from "./GoalUsage";
import { useGoalControls } from "./useGoalControls";

/**
 * The goal the agent works towards, on one line: where it stands, what it has
 * used, and what the provider lets the user do about it. A second line appears
 * only when there is something to say or do.
 */
export function GoalSection({
  goal,
  isAgentWorking,
  shortcutsEnabled,
}: {
  goal: SessionGoal;
  isAgentWorking: boolean;
  shortcutsEnabled: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const [expanded, setExpanded] = useState(false);
  // Not in the buttons: folded, the section keeps its shortcuts.
  const controls = useGoalControls(goal, isAgentWorking, shortcutsEnabled, "agent");
  const { working } = controls;
  const state = goalStateLabel(goal, working, t);
  const advice = goalAdvice(goal, working, t);
  const label = t("goal.title", "Goal");

  return (
    <StackSection
      tone={goalNeedsAttention(goal) ? "attention" : "goal"}
      label={label}
      data-goal={goal.status}
      icon={<Target />}
      title={
        <>
          {label} · {state}
        </>
      }
      summary={goal.objective}
      opensOnArrival={false}
      headerClassName="flex-wrap gap-y-1"
      hint={
        <button
          type="button"
          aria-expanded={expanded}
          title={goal.objective}
          onClick={() => setExpanded((open) => !open)}
          className="block w-full truncate rounded text-left text-foreground/80 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none phone:min-h-11"
        >
          {goal.objective}
        </button>
      }
      actions={
        <>
          {/* Short of room, the figures take a line of their own. */}
          <GoalUsage goal={goal} className="order-last basis-full @lg:order-none @lg:basis-auto" />
          <GoalButtons goal={goal} controls={controls} />
        </>
      }
    >
      {(expanded || goal.note || advice) && (
        <div className="flex flex-col gap-1 px-1.5 pb-0.5 text-xs leading-5 text-muted-foreground">
          {expanded && (
            <p className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap text-foreground/80">
              {goal.objective}
            </p>
          )}
          {goal.note && (
            // One line until it is what the user has to read, or asks for it.
            <p
              className={cn(
                "break-words",
                !expanded && (goalNeedsAttention(goal) ? "line-clamp-3" : "line-clamp-1"),
              )}
              title={goal.note}
            >
              {goal.note}
            </p>
          )}
          {advice && <p>{advice}</p>}
        </div>
      )}
    </StackSection>
  );
}
