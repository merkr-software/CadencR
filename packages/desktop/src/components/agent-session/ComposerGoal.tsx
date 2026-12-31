import type { ComponentProps, ReactElement } from "react";
import { StackUnread } from "@/components/composer/StackUnread";
import { GoalSection } from "@/components/goal/GoalSection";
import { useGoalControls } from "@/components/goal/useGoalControls";
import { useSessionGoal } from "@/components/goal/useSessionGoal";
import { useHomeBeside } from "@/components/home/home-beside";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AgentSessionProps } from "./types";

/**
 * The goal this conversation's agent works towards, when its provider reports
 * one. While Home shows it next to the agent, only its shortcuts stay here.
 */
export function ComposerGoal({
  sessionProps: { sessionId, disableShortcuts = false },
  isAgentWorking,
  agentTabActive,
}: {
  sessionProps: Pick<AgentSessionProps, "sessionId" | "disableShortcuts">;
  isAgentWorking: boolean;
  agentTabActive: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const active = useSettledWorkspaceActive();
  const inHome = useHomeBeside().has("status");
  const { goal, unread, retrying, retry } = useSessionGoal(sessionId, active);
  if (goal) {
    const Section = inHome ? GoalShortcuts : GoalSection;
    return (
      <Section
        key={goal.session_id}
        goal={goal}
        isAgentWorking={isAgentWorking}
        shortcutsEnabled={agentTabActive && !disableShortcuts}
      />
    );
  }
  return unread && !inHome ? (
    <StackUnread
      label={t("goal.checkFailed", "Couldn't check whether this conversation has a goal.")}
      retrying={retrying}
      onRetry={retry}
    />
  ) : null;
}

/** The goal's keys, without its section. Home has its own, for when it has the focus. */
function GoalShortcuts({
  goal,
  isAgentWorking,
  shortcutsEnabled,
}: ComponentProps<typeof GoalSection>): null {
  useGoalControls(goal, isAgentWorking, shortcutsEnabled, "agent");
  return null;
}
