import type { ReactElement, ReactNode } from "react";
import { Loader2, Pause, Play, Square, X } from "lucide-react";
import type { SessionGoal, SessionGoalRequest } from "@/api/generated";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import { goalIsOver } from "./goal-copy";
import type { GoalControls } from "./useGoalControls";

/** What the provider lets the user do about a goal; the names show where the container has room. */
export function GoalButtons({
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
