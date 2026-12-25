import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useActOnSessionGoal, type SessionGoal, type SessionGoalRequest } from "@/api/generated";
import { toastError } from "@/lib/api-errors";
import { invalidateGoals } from "@/lib/goal/invalidate";
import { useUiTranslation } from "@/lib/i18n/ui";

/** How long an accepted change may take to show before its button comes back. */
const CHANGE_SHOWN_WITHIN_MS = 10_000;

export interface GoalActions {
  /** The change asked for and not shown yet. */
  pending: SessionGoalRequest | null;
  act: (action: SessionGoalRequest) => void;
}

/**
 * Ask for a change of the goal. It stays pending until the goal read from the
 * service moves: a provider that takes it as a prompt answers before it applies.
 */
export function useGoalActions(goal: SessionGoal, working: boolean): GoalActions {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const [asked, setAsked] = useState<{ action: SessionGoalRequest; from: SessionGoal } | null>(
    null,
  );
  const change = useActOnSessionGoal({
    mutation: {
      onSuccess: () => invalidateGoals(client, goal.session_id),
      onError: (error) => {
        setAsked(null);
        toastError(error, t("goal.actionFailed", "Couldn't change the goal. Try again."));
        // Another device, or the agent, may have changed it.
        void invalidateGoals(client, goal.session_id);
      },
    },
  });
  const shown =
    asked !== null &&
    (asked.from.status !== goal.status ||
      // Resuming a goal that stayed active only sets the agent to work again.
      (asked.action === "resume" && goal.status === "active" && working));
  const waiting = asked !== null && !shown;
  useEffect(() => {
    if (!asked || change.isPending) return;
    if (!waiting) {
      setAsked(null);
      return;
    }
    const timer = setTimeout(() => setAsked(null), CHANGE_SHOWN_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [asked, change.isPending, waiting]);

  const pending = change.isPending || waiting ? (asked?.action ?? null) : null;
  return {
    pending,
    act: (action) => {
      if (pending) return;
      setAsked({ action, from: goal });
      change.mutate({ sessionId: goal.session_id, data: { action } });
    },
  };
}
