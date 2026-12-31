import type { SessionGoal } from "@/api/generated";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useScopedShortcut } from "@/hooks/useShortcut";
import { useGoalActions, type GoalActions } from "./useGoalActions";

/** A provider may report each turn of a goal: a gap this short isn't the agent stopping. */
const BETWEEN_TURNS_MS = 1_500;

export interface GoalControls extends GoalActions {
  /** The agent works, or did a moment ago. */
  working: boolean;
  /** The agent is on the goal now. */
  running: boolean;
  /** What the one button for both does, when the provider takes either. */
  toggle: "pause" | "resume" | null;
  canStop: boolean;
}

/**
 * What the user can do about the goal now, from its buttons or the keyboard.
 * Its keys act while `scope` has the focus.
 */
export function useGoalControls(
  goal: SessionGoal,
  isAgentWorking: boolean,
  shortcutsEnabled: boolean,
  scope: "agent" | "home",
): GoalControls {
  const workedJustNow = useDebouncedValue(isAgentWorking, BETWEEN_TURNS_MS);
  const working = isAgentWorking || workedJustNow;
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
    scope,
    { enabled: shortcutsEnabled && toggle !== null, preventDefault: true },
  );
  useScopedShortcut("agent-goal-stop", () => act("stop"), scope, {
    enabled: shortcutsEnabled && canStop,
    preventDefault: true,
  });
  return { pending, act, working, running, toggle, canStop };
}
