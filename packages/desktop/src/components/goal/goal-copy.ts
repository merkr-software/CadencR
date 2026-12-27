import type { SessionGoal } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

/** A goal waiting for the user, or for a limit to reset. */
export function goalNeedsAttention(goal: SessionGoal): boolean {
  return (
    goal.status === "blocked" || goal.status === "usage_limited" || goal.status === "budget_limited"
  );
}

/** Reached, or given up by the agent with nothing left to do about it. */
export function goalIsOver(goal: SessionGoal): boolean {
  return goal.status === "complete" || (goal.status === "blocked" && goal.actions.length === 0);
}

/** Where the goal stands. An active goal nobody works on isn't running. */
export function goalStateLabel(goal: SessionGoal, working: boolean, t: UiTranslator): string {
  switch (goal.status) {
    case "active":
      return working ? t("goal.state.running", "Running") : t("goal.state.waiting", "Waiting");
    case "paused":
      return t("goal.state.paused", "Paused");
    case "blocked":
      return t("goal.state.blocked", "Blocked");
    case "usage_limited":
      return t("goal.state.usageLimited", "Usage limit reached");
    case "budget_limited":
      return t("goal.state.budgetLimited", "Budget used up");
    case "complete":
      return t("goal.state.complete", "Reached");
  }
}

/** What the user can do about it, when the state alone doesn't say. */
export function goalAdvice(goal: SessionGoal, working: boolean, t: UiTranslator): string | null {
  const resumes = goal.actions.includes("resume");
  switch (goal.status) {
    case "active":
      return working
        ? null
        : t(
            "goal.advice.waiting",
            "The agent has stopped working. It returns to this goal with your next message.",
          );
    case "blocked":
      if (goalIsOver(goal)) {
        return t("goal.advice.budgetLimited", "To go on, give the agent a new goal.");
      }
      return resumes
        ? t("goal.advice.blocked", "Give the agent what it is missing, then resume the goal.")
        : t("goal.advice.blockedReply", "Give the agent what it is missing.");
    case "usage_limited":
      return resumes
        ? t("goal.advice.usageLimited", "Resume the goal once the usage limit has reset.")
        : t("goal.advice.usageLimitedWait", "The goal can go on once the usage limit has reset.");
    case "budget_limited":
      return t("goal.advice.budgetLimited", "To go on, give the agent a new goal.");
    case "paused":
    case "complete":
      return null;
  }
}
