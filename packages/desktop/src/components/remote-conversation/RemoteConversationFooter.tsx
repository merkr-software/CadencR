import { memo, type ReactElement } from "react";
import { CircleHelp, MonitorIcon, ServerOff } from "lucide-react";
import { ConversationNotice } from "@/components/agent-session/ConversationNotice";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { PendingPlanApproval } from "@/stores/ws-session-types";
import type { AgentQuestion } from "@/types/agent-question";
import type { PendingPermission } from "@/types/agent-permission";

export interface RemoteGate {
  questions: readonly AgentQuestion[];
  permission: PendingPermission | null;
  planApproval: PendingPlanApproval | null;
}

/** What the agent waits on, in one line: the question, the tool it asks for, or a plan. */
function useGateSummary(gate: RemoteGate): string | null {
  const { t } = useUiTranslation();
  const question = gate.questions[0]?.question;
  if (question) return question;
  if (gate.permission) {
    return t("mesh.conversation.gate.permission", "Permission to use {{tool}}", {
      tool: gate.permission.toolName,
    });
  }
  if (gate.planApproval) return t("mesh.conversation.gate.plan", "A plan to approve");
  return null;
}

/**
 * The bottom of another machine's conversation, where the composer sits on
 * this machine's: what the agent waits on (read only) and which machine runs
 * it. The composer itself arrives with delegation (p2b).
 */
export const RemoteConversationFooter = memo(function RemoteConversationFooter({
  machineName,
  waiting,
  offline,
  gate,
}: {
  machineName: string;
  /** The agent waits on the user (`question` status on its machine). */
  waiting: boolean;
  offline: boolean;
  gate: RemoteGate;
}): ReactElement {
  const { t } = useUiTranslation();
  const summary = useGateSummary(gate);
  return (
    <div className="shrink-0 pb-3">
      {offline ? (
        <ConversationNotice
          role="note"
          icon={ServerOff}
          title={t("mesh.conversation.offline", "{{machine}} is offline", { machine: machineName })}
        >
          {t(
            "mesh.conversation.offlineTranscript",
            "This is the transcript as last received. It updates when the machine is back.",
          )}
        </ConversationNotice>
      ) : null}
      {waiting && !offline ? (
        <ConversationNotice
          role="note"
          icon={CircleHelp}
          title={t("mesh.conversation.waiting", "Waiting for an answer on {{machine}}", {
            machine: machineName,
          })}
        >
          {summary ?? t("mesh.conversation.waitingHint", "The agent is waiting for a decision.")}
        </ConversationNotice>
      ) : null}
      <p
        data-remote-conversation-notice
        className="mx-4 mt-2 flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <MonitorIcon className="size-3.5 shrink-0" aria-hidden />
        {t("mesh.conversation.onMachine", "Conversation on {{machine}}", { machine: machineName })}
      </p>
    </div>
  );
});
