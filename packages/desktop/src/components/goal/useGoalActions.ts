import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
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

interface AskedChange {
  action: SessionGoalRequest;
  from: SessionGoal;
  /** The service took it: the goal has yet to show it. */
  accepted: boolean;
}

/**
 * The change asked for in each session. Shared: the composer's keys and Home's
 * buttons act on the same goal, and one must not repeat what the other asked.
 */
const useAskedChanges = create<Readonly<Record<number, AskedChange | undefined>>>(() => ({}));

function setAsked(sessionId: number, asked: AskedChange | undefined): void {
  useAskedChanges.setState({ [sessionId]: asked });
}

/** The session has no goal left: what was asked of it is done. */
export function forgetAskedChange(sessionId: number): void {
  if (useAskedChanges.getState()[sessionId]) setAsked(sessionId, undefined);
}

function acceptAsked(sessionId: number): void {
  const asked = useAskedChanges.getState()[sessionId];
  if (!asked) return;
  const accepted = { ...asked, accepted: true };
  setAsked(sessionId, accepted);
  setTimeout(() => {
    if (useAskedChanges.getState()[sessionId] === accepted) setAsked(sessionId, undefined);
  }, CHANGE_SHOWN_WITHIN_MS);
}

/**
 * Ask for a change of the goal. It stays pending until the goal read from the
 * service moves: a provider that takes it as a prompt answers before it applies.
 */
export function useGoalActions(goal: SessionGoal, working: boolean): GoalActions {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const sessionId = goal.session_id;
  const asked = useAskedChanges((state) => state[sessionId]);
  const change = useActOnSessionGoal({
    mutation: {
      onSuccess: () => {
        acceptAsked(sessionId);
        return invalidateGoals(client, sessionId);
      },
      onError: (error) => {
        setAsked(sessionId, undefined);
        toastError(error, t("goal.actionFailed", "Couldn't change the goal. Try again."));
        // Another device, or the agent, may have changed it.
        void invalidateGoals(client, sessionId);
      },
    },
  });
  const shown =
    asked !== undefined &&
    (asked.from.status !== goal.status ||
      asked.from.objective !== goal.objective ||
      // Resuming a goal that stayed active only sets the agent to work again.
      (asked.action === "resume" && goal.status === "active" && working));
  useEffect(() => {
    if (asked?.accepted && shown) setAsked(sessionId, undefined);
  }, [asked, sessionId, shown]);

  return {
    pending: asked && !(asked.accepted && shown) ? asked.action : null,
    act: (action) => {
      if (useAskedChanges.getState()[sessionId]) return;
      setAsked(sessionId, { action, from: goal, accepted: false });
      change.mutate({ sessionId, data: { action } });
    },
  };
}
