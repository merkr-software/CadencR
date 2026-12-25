import type { ReactElement } from "react";
import { useGetSessionGoal } from "@/api/generated";
import { StackUnread } from "@/components/composer/StackUnread";
import { GoalSection } from "@/components/goal/GoalSection";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AgentSessionProps } from "./types";

/** The goal this conversation's agent works towards, when its provider reports one. */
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
  const goal = useGetSessionGoal(sessionId ?? 0, {
    query: { enabled: active && sessionId != null },
  });
  if (goal.data) {
    return (
      <GoalSection
        key={goal.data.session_id}
        goal={goal.data}
        isAgentWorking={isAgentWorking}
        shortcutsEnabled={agentTabActive && !disableShortcuts}
      />
    );
  }
  // A retry clears the error before it has an answer: keep saying it until then.
  return goal.data === undefined && goal.errorUpdateCount > 0 ? (
    <StackUnread
      label={t("goal.checkFailed", "Couldn't check whether this conversation has a goal.")}
      retrying={goal.isFetching}
      onRetry={() => void goal.refetch()}
    />
  ) : null;
}
