import { memo, useCallback, useMemo, useRef, type ReactElement, type RefObject } from "react";
import { Loader2, ServerOff } from "lucide-react";
import { AgentPromptBar, type AgentPromptBarHandle } from "@/components/AgentPromptBar";
import type { AgentPromptBarProps } from "@/components/agent-prompt-bar-types";
import type { MetaBarHandle } from "@/components/agent-session/MetaBar";
import { ConversationNotice } from "@/components/agent-session/ConversationNotice";
import type { MachineConversationRef } from "@/hooks/useMachinePromptDraft";
import type { WebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { useLatestRef } from "@/hooks/useLatestRef";
import { toastError } from "@/lib/api-errors";
import { compactionSendRefusal } from "@/lib/compaction-send-guard";
import { isCompactActionPrompt } from "@/lib/provider-host-capabilities";
import { getCatalogProviderMetadata } from "@/lib/provider-catalog-registry";
import {
  claimReturnedFirstPrompt,
  releaseReturnedFirstPrompt,
  settleFirstPrompt,
  type PendingFirstPrompt,
} from "@/lib/mesh/pending-first-prompt";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { LiveAgentStatus } from "@/types/agent";
import type { PermissionDecisionValue } from "@/types/agent-permission";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import { RemoteSessionInstruments, useRemoteSessionInfo } from "./RemoteSessionInstruments";
import { markFirstPromptSending, useFirstPromptSending } from "./first-prompt-progress";
import { promptInHistory } from "./remote-first-prompt";
import type { RemoteSessionRuntime } from "./useRemoteSessionRuntime";
import type { RestoreFirstPrompt } from "./useRemoteFirstPrompt";

interface RemoteComposerProps {
  sessionId: string;
  conversation: MachineConversationRef;
  controls: WebSocketSessionControls;
  runtime: RemoteSessionRuntime;
  machineName: string;
  /** The conversation's status on its machine. */
  status: LiveAgentStatus;
  reachable: boolean;
  promptBarRef: RefObject<AgentPromptBarHandle | null>;
}

/**
 * Prompts, gate answers and Stop, all over the conversation's own socket on
 * its machine (`ws-remote-*` session): never this machine's service. Each
 * prompt carries the profile picked there, as a local prompt does.
 */
function useRemoteComposerActions(
  controls: WebSocketSessionControls,
  runtime: RemoteSessionRuntime,
) {
  // Read when a callback runs: the controls change with every gate.
  const latest = useLatestRef(controls);
  const latestRuntime = useLatestRef(runtime);
  return useMemo(
    () => ({
      onSend: async (text: string, attachments?: PromptAttachmentPayload[]): Promise<void> => {
        const ws = latest.current;
        const { supportsProfiles, profile } = latestRuntime.current;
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
        let first: PendingFirstPrompt | null = null;
        try {
          const refusal = compactionSendRefusal(ws.isCompacting, { attachments });
          if (refusal) throw refusal;
          first = returnedFirstPromptFor(ws.sessionId);
          // The composer holds other prompts until it is through: none overtakes it.
          if (first) markFirstPromptSending(ws.sessionId, true);
          await ws.deliverPrompt(text, {
            attachments,
            claudeProfile: supportsProfiles ? profile.promptProfile : undefined,
            // The first prompt given back: still under its uuid, with its branch and worktree.
            ...(first
              ? { messageUuid: first.messageUuid, branchSetup: first.options.branchSetup }
              : {}),
          });
          if (first) settleFirstPrompt(ws.sessionId);
        } catch (error) {
          if (first) releaseReturnedFirstPrompt(ws.sessionId);
          toastError(
            error,
            translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
          );
          throw error;
        } finally {
          if (first) markFirstPromptSending(ws.sessionId, false);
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
    [latest, latestRuntime],
  );
}

/**
 * The first prompt this composer was given back, claimed for this send, while
 * the machine does not hold it yet: once its history does, it arrived and the
 * next send is a new prompt.
 */
function returnedFirstPromptFor(sessionId: string): PendingFirstPrompt | null {
  const first = claimReturnedFirstPrompt(sessionId);
  if (first && promptInHistory(sessionId, first.messageUuid)) {
    settleFirstPrompt(sessionId);
    return null;
  }
  return first;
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

/** The mode, model, effort and Fast mode chips, and the "…" menu, of that machine. */
function useRemoteInstruments(
  controls: WebSocketSessionControls,
  runtime: RemoteSessionRuntime,
  promptBarRef: RefObject<AgentPromptBarHandle | null>,
) {
  const metaBarRef = useRef<MetaBarHandle>(null);
  const openModelPicker = useCallback(() => metaBarRef.current?.openModelPicker(), []);
  const focusPrompt = useCallback(() => promptBarRef.current?.focusInput(), [promptBarRef]);
  const sessionInfo = useRemoteSessionInfo(controls, runtime);
  const instruments = (
    <RemoteSessionInstruments
      controls={controls}
      runtime={runtime}
      metaBarRef={metaBarRef}
      onModelSelected={focusPrompt}
    />
  );
  return { instruments, sessionInfo, openModelPicker };
}

/**
 * The composer of a conversation that runs on another machine: the same
 * prompt bar as this machine's, wired to that machine's socket, with its
 * queue, model, mode, effort, Fast mode and profile there, and a draft kept
 * here per machine and conversation. What only makes sense here is left out:
 * this machine's files and conversations (`@`, `@@`), its prompt history,
 * schedules and side questions.
 */
export const RemoteComposer = memo(function RemoteComposer({
  sessionId,
  conversation,
  controls,
  runtime,
  machineName,
  status,
  reachable,
  promptBarRef,
}: RemoteComposerProps): ReactElement {
  const actions = useRemoteComposerActions(controls, runtime);
  // Nothing overtakes the first prompt while its settings are confirmed and it is sent.
  const firstPromptSending = useFirstPromptSending(sessionId);
  const slash = useRemoteSlashCommands(sessionId);
  const { instruments, sessionInfo, openModelPicker } = useRemoteInstruments(
    controls,
    runtime,
    promptBarRef,
  );
  const props: AgentPromptBarProps = {
    onSend: actions.onSend,
    onStop: actions.onStop,
    status,
    disabled: !reachable || firstPromptSending,
    wsSessionId: sessionId,
    machineSessionId: controls.sessionDbId ?? undefined,
    machineConversation: conversation,
    providerId: controls.currentSelection?.providerId,
    permissionMode: controls.permissionMode,
    onPermissionModeToggle: runtime.handlePermissionModeToggle,
    onOpenModelPicker: openModelPicker,
    steeringAcknowledged: runtime.steeringAcknowledged,
    sessionInfo,
    instrumentLeading: instruments,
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
      {reachable && firstPromptSending ? <FirstPromptNotice machineName={machineName} /> : null}
      <AgentPromptBar ref={promptBarRef} {...props} />
    </div>
  );
});

/** Progress, not a warning: the first prompt is on its way, the composer waits for it. */
function FirstPromptNotice({ machineName }: { machineName: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      role="status"
      data-first-prompt-sending
      className="mx-4 mt-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      <span className="min-w-0 truncate">
        {t("mesh.conversation.firstPromptSending", "Sending the first prompt to {{machine}}…", {
          machine: machineName,
        })}
      </span>
    </div>
  );
}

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

/**
 * Give a first prompt that could not be sent back to this conversation's
 * composer, text and attachments, before what was typed since. False when
 * no composer is on screen to take it (the view was left meanwhile).
 */
export function useRestorePrompt(
  promptBarRef: RefObject<AgentPromptBarHandle | null>,
): RestoreFirstPrompt {
  return useCallback(
    (prompt) => {
      const bar = promptBarRef.current;
      if (!bar) return false;
      bar.restorePrompt({ text: prompt.text, attachments: prompt.options.attachments ?? [] });
      return true;
    },
    [promptBarRef],
  );
}
