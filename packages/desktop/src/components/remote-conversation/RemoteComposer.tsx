import { memo, useCallback, useMemo, type ReactElement, type RefObject } from "react";
import { ServerOff } from "lucide-react";
import { AgentPromptBar, type AgentPromptBarHandle } from "@/components/AgentPromptBar";
import type { AgentPromptBarProps } from "@/components/agent-prompt-bar-types";
import { ConversationNotice } from "@/components/agent-session/ConversationNotice";
import type { WebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { useLatestRef } from "@/hooks/useLatestRef";
import { toastError } from "@/lib/api-errors";
import { compactionSendRefusal } from "@/lib/compaction-send-guard";
import { isCompactActionPrompt } from "@/lib/provider-host-capabilities";
import { getCatalogProviderMetadata } from "@/lib/provider-catalog-registry";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { LiveAgentStatus } from "@/types/agent";
import type { PermissionDecisionValue } from "@/types/agent-permission";
import type { PromptAttachmentPayload } from "@/types/agent-types";

interface RemoteComposerProps {
  sessionId: string;
  controls: WebSocketSessionControls;
  machineName: string;
  /** The conversation's status on its machine. */
  status: LiveAgentStatus;
  reachable: boolean;
  promptBarRef: RefObject<AgentPromptBarHandle | null>;
}

/**
 * Prompts, gate answers and Stop, all over the conversation's own socket on
 * its machine (`ws-remote-*` session): never this machine's service.
 */
function useRemoteComposerActions(controls: WebSocketSessionControls) {
  // Read when a callback runs: the controls change with every gate.
  const latest = useLatestRef(controls);
  return useMemo(
    () => ({
      onSend: async (text: string, attachments?: PromptAttachmentPayload[]): Promise<void> => {
        const ws = latest.current;
        if (text.trim() === "/clear") {
          ws.clearSession();
          return;
        }
        const compactAction =
          getCatalogProviderMetadata(ws.currentSelection?.providerId)?.compactAction ?? false;
        if (isCompactActionPrompt(text, compactAction)) {
          ws.compactSession();
          return;
        }
        try {
          const refusal = compactionSendRefusal(ws.isCompacting, { attachments });
          if (refusal) throw refusal;
          await ws.deliverPrompt(text, { attachments });
        } catch (error) {
          toastError(
            error,
            translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
          );
          throw error;
        }
      },
      onStop: (): void => latest.current.interrupt(),
      onPermissionDecision: (
        decision: PermissionDecisionValue,
        feedback?: string,
        optionId?: string,
      ): void => {
        const ws = latest.current;
        ws.respondToPermission(ws.pendingRequestId, decision, feedback, optionId);
      },
      onGateClose: (): void => latest.current.closeGate("escape"),
    }),
    [latest],
  );
}

/** The provider's commands the machine listed for this session. */
function useRemoteSlashCommands(sessionId: string) {
  const commands = useWsSessionStore((state) => state.sessions[sessionId]?.slashCommands);
  const loading = useWsSessionStore(
    (state) => state.sessions[sessionId]?.slashCommandsLoading ?? false,
  );
  const error = useWsSessionStore((state) => state.sessions[sessionId]?.slashCommandsError ?? null);
  const policy = useWsSessionStore((state) => state.sessions[sessionId]?.promptCommandPolicy);
  return { commands, loading, error, policy };
}

/**
 * The composer of a conversation that runs on another machine: the same
 * prompt bar as this machine's, wired to that machine's socket. What only
 * makes sense here is left out: this machine's files and conversations (`@`,
 * `@@`), its prompt history, queue, drafts, schedules and side questions.
 */
export const RemoteComposer = memo(function RemoteComposer({
  sessionId,
  controls,
  machineName,
  status,
  reachable,
  promptBarRef,
}: RemoteComposerProps): ReactElement {
  const actions = useRemoteComposerActions(controls);
  const slash = useRemoteSlashCommands(sessionId);
  const props: AgentPromptBarProps = {
    onSend: actions.onSend,
    onStop: actions.onStop,
    status,
    disabled: !reachable,
    wsSessionId: sessionId,
    providerId: controls.currentSelection?.providerId,
    localReferences: false,
    contextUsage: controls.contextUsage,
    pendingQuestions: controls.pendingQuestions.length > 0 ? controls.pendingQuestions : undefined,
    pendingQuestionRequestId: controls.pendingRequestId,
    onQuestionResponse: controls.respondToQuestion,
    pendingPermission: controls.pendingPermission,
    onPermissionDecision: actions.onPermissionDecision,
    isSubmittingPermission: controls.isSubmittingPermission,
    pendingPlanApproval: controls.pendingPlanApproval,
    onPlanApprove: controls.approvePlan,
    onPlanRequestChanges: controls.requestPlanChanges,
    onGateClose: actions.onGateClose,
    slashCommandsOverride: slash.commands,
    slashCommandsLoading: slash.loading,
    slashCommandsError: slash.error,
    promptCommandPolicy: slash.policy,
  };
  return (
    <div
      data-remote-composer
      className="flex min-h-0 shrink-0 flex-col pb-[var(--app-inset-bottom)]"
    >
      {reachable ? null : <OfflineNotice machineName={machineName} />}
      <AgentPromptBar ref={promptBarRef} {...props} />
    </div>
  );
});

function OfflineNotice({ machineName }: { machineName: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <ConversationNotice
      role="note"
      icon={ServerOff}
      title={t("mesh.conversation.offline", "{{machine}} is offline", { machine: machineName })}
    >
      {t(
        "mesh.conversation.offlineComposer",
        "This is the transcript as last received. You can write again when the machine is back.",
      )}
    </ConversationNotice>
  );
}

/** Give a prompt that could not be sent back to the composer, as a draft. */
export function useRestoreDraft(
  promptBarRef: RefObject<AgentPromptBarHandle | null>,
): (text: string) => void {
  return useCallback((text: string) => promptBarRef.current?.setDraft(text), [promptBarRef]);
}
