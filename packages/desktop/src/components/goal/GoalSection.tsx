import { useState, type ReactElement, type ReactNode } from "react";
import { Loader2, Pause, Play, Square, Target, X } from "lucide-react";
import type { SessionGoal, SessionGoalRequest } from "@/api/generated";
import { StackSection } from "@/components/composer/ComposerStack";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { goalAdvice, goalIsOver, goalNeedsAttention, goalStateLabel } from "./goal-copy";
import { GoalUsage } from "./GoalUsage";
import { useGoalControls, type GoalControls } from "./useGoalControls";

/** A provider may report each turn of a goal: a gap this short isn't the agent stopping. */
const BETWEEN_TURNS_MS = 1_500;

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
  const workedJustNow = useDebouncedValue(isAgentWorking, BETWEEN_TURNS_MS);
  const working = isAgentWorking || workedJustNow;
  // Not in the buttons: folded, the section keeps its shortcuts.
  const controls = useGoalControls(goal, working, shortcutsEnabled);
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

function GoalButtons({
  goal,
  controls,
}: {
  goal: SessionGoal;
  controls: GoalControls;
}): ReactElement {
  const { t } = useUiTranslation();
  const { pending, act, running, toggle, canStop } = controls;
  const toggleKeys = useShortcutKeys("agent-goal-toggle");
  const stopKeys = useShortcutKeys("agent-goal-stop");
  const button = { pending, onAct: act };

  return (
    <span className="flex shrink-0 items-center gap-0.5">
      {toggle === "pause" && (
        <GoalButton
          {...button}
          action="pause"
          label={t("goal.action.pause", "Pause")}
          hint={t("goal.action.pauseHint", "Pause the goal and stop the agent")}
          keys={toggleKeys}
          icon={<Pause />}
        />
      )}
      {toggle === "resume" && (
        <GoalButton
          {...button}
          action="resume"
          label={t("goal.action.resume", "Resume")}
          hint={t("goal.action.resumeHint", "Resume the goal")}
          keys={toggleKeys}
          icon={<Play />}
        />
      )}
      {canStop && (
        <GoalButton
          {...button}
          action="stop"
          label={t("goal.action.stop", "Stop")}
          hint={
            running
              ? t("goal.action.stopHint", "Stop the goal and the agent")
              : t("goal.action.stopGoalHint", "Stop the goal")
          }
          keys={stopKeys}
          icon={<Square />}
        />
      )}
      {goalIsOver(goal) && (
        <GoalButton
          {...button}
          action="dismiss"
          label={t("goal.action.dismiss", "Hide")}
          hint={t("goal.action.dismissHint", "Hide this goal")}
          icon={<X />}
        />
      )}
    </span>
  );
}

function GoalButton({
  action,
  label,
  hint,
  keys,
  icon,
  pending,
  onAct,
}: {
  action: SessionGoalRequest;
  label: string;
  hint: string;
  keys?: string[];
  icon: ReactNode;
  pending: SessionGoalRequest | null;
  onAct: (action: SessionGoalRequest) => void;
}): ReactElement {
  return (
    <ShortcutTooltip label={hint} keys={keys} above alignRight>
      <Button
        variant="ghost"
        size="xs"
        aria-label={hint}
        aria-busy={pending === action || undefined}
        disabled={pending !== null}
        onClick={() => onAct(action)}
        className="text-muted-foreground phone:h-11 phone:min-w-11"
      >
        {pending === action ? <Loader2 className="animate-spin" /> : icon}
        <span className="hidden @lg:inline">{label}</span>
      </Button>
    </ShortcutTooltip>
  );
}
