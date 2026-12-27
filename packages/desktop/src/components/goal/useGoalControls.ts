import type { SessionGoal } from "@/api/generated";
import { useScopedShortcut } from "@/hooks/useShortcut";
import { useGoalActions, type GoalActions } from "./useGoalActions";

export interface GoalControls extends GoalActions {
  /** The agent is on the goal now. */
  running: boolean;
  /** What the one button for both does, when the provider takes either. */
  toggle: "pause" | "resume" | null;
  canStop: boolean;
}

/** What the user can do about the goal now, from its buttons or the keyboard. */
export function useGoalControls(
  goal: SessionGoal,
  working: boolean,
  shortcutsEnabled: boolean,
): GoalControls {
  const { pending, act } = useGoalActions(goal, working);
  const running = goal.status === "active" && working;
  const canPause = running && goal.actions.includes("pause");
  const canResume = !running && goal.actions.includes("resume");
  const toggle = canPause ? "pause" : canResume ? "resume" : null;
  const canStop = goal.actions.includes("stop");
  useScopedShortcut(
    "agent-goal-toggle",
    () => {
      if (toggle) act(toggle);
    },
    "agent",
    { enabled: shortcutsEnabled && toggle !== null, preventDefault: true },
  );
  useScopedShortcut("agent-goal-stop", () => act("stop"), "agent", {
    enabled: shortcutsEnabled && canStop,
    preventDefault: true,
  });
  return { pending, act, running, toggle, canStop };
}
