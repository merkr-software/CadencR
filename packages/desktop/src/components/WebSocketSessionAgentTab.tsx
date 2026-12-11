import { useUiTranslation } from "@/lib/i18n/ui";
import { compactionSendRefusal } from "@/lib/compaction-send-guard";
import { useCallback, useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AgentIcon } from "@/components/AgentIcon";
import { LazyAgentSession } from "@/components/lazy/agent-session-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { SessionInfoMcpServersProvider } from "@/components/agent-session/McpServersRow";
import { isNewConversation } from "@/components/agent-session/AgentSessionHistoryFailure";
import { resolveWorktreeChoice } from "@/lib/worktree-mode";
import { toastError } from "@/lib/api-errors";
import { firstPromptBranchSetup } from "@/components/worktree-send-helpers";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";
import type { FeatureTabDef } from "@/components/feature-layout/types";
import { useCheckoutBranch, useSetFeatureSetting } from "@/api/generated";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import {
  claudeProfileForPrompt,
  launchProfileForPrompt,
  type useSessionControls,
  type useSessionFeatureData,
} from "@/components/WebSocketSessionFeatureBlockHooks";
import { isCompactActionPrompt } from "@/lib/provider-host-capabilities";
import type { UseSessionTabsArgs } from "./WebSocketSessionFeatureBlockTabs";

import type { AgentSessionProps, SessionConfigControls } from "./agent-session/types";
import { useSessionTranscript } from "@/hooks/useWebSocketSession";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { applyThinkingEffort } from "@/components/sessionThinkingEffort";
import { useLaunchOnMachine } from "@/hooks/useLaunchOnMachine";

type SessionControls = ReturnType<typeof useSessionControls>;

/**
 * What a runtime change needs of a session's controls: this machine's
 * (`useSessionControls`) or a conversation's on another machine.
 */
export type RuntimeChangeControls<K extends keyof SessionControls["ws"]> = Pick<
  SessionControls,
  "supportsConfigInheritance"
> & { ws: Pick<SessionControls["ws"], K> };
const NO_SLASH_COMMANDS: NonNullable<AgentSessionProps["slashCommandsOverride"]> = [];

/**
 * The latest value, read at call time. `controls.ws` changes with every
 * session setting and gate; callbacks that close over it would change identity
 * with it and re-render the composer each time.
 */
function useLatestRef<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** Composer callbacks that keep their identity across stream deltas. */
function useStableSessionCallbacks(controls: SessionControls) {
  const latest = useLatestRef(controls);
  return useMemo(
    () => ({
      onPermissionDecision: (
        decision: Parameters<NonNullable<AgentSessionProps["onPermissionDecision"]>>[0],
        feedback?: string,
        optionId?: string,
      ): void => {
        const { ws } = latest.current;
        ws.respondToPermission(ws.pendingRequestId, decision, feedback, optionId);
      },
      onGateClose: (): void => latest.current.ws.closeGate("escape"),
      onModelChange: (nextProviderId: string, modelId: string): void =>
        handleModelChange(nextProviderId, modelId, latest.current),
      onThinkingEffortChange: (effort: string | undefined): void =>
        applyThinkingEffort(latest.current, effort),
      onFastModeChange: (enabled: boolean): Promise<void> =>
        changeFastMode(latest.current, enabled),
    }),
    [latest],
  );
}

function useSessionConfigControls(
  controls: ReturnType<typeof useSessionControls>,
): SessionConfigControls | undefined {
  return useMemo<SessionConfigControls | undefined>(
    () =>
      controls.ws.runtimeConfigReady || controls.ws.runtimeSessionId
        ? {
            config: controls.ws.sessionConfig,
            loading: controls.ws.sessionConfigLoading,
            supported: controls.ws.sessionConfigSupported,
            error: controls.ws.sessionConfigError,
            pendingId: controls.ws.pendingSessionConfigId,
            onRefresh: controls.ws.requestSessionConfig,
            onChange: controls.ws.setSessionConfigOption,
          }
        : undefined,
    [
      controls.ws.pendingSessionConfigId,
      controls.ws.requestSessionConfig,
      controls.ws.runtimeSessionId,
      controls.ws.runtimeConfigReady,
      controls.ws.sessionConfig,
      controls.ws.sessionConfigError,
      controls.ws.sessionConfigLoading,
      controls.ws.sessionConfigSupported,
      controls.ws.setSessionConfigOption,
    ],
  );
}

function AgentTabContent({
  args,
  onSend,
  hasAccessModes,
}: {
  args: UseSessionTabsArgs;
  onSend: ReturnType<typeof useAgentSendHandler>;
  hasAccessModes: boolean;
}): ReactElement {
  const { sessionId, featureId, projectId, data, controls, refs, agentVisible, hotkeysEnabled } =
    args;
  const sessionConfigControls = useSessionConfigControls(controls);
  const callbacks = useStableSessionCallbacks(controls);
  // The only subscriber to the transcript: each streamed token re-renders
  // this tab's content, not the workspace that holds it.
  const transcript = useSessionTranscript(sessionId, controls.ws.sessionDbId);
  const { t } = useUiTranslation();
  return (
    <SessionInfoMcpServersProvider
      mcpServers={controls.ws.mcpServers}
      error={controls.ws.mcpServersError}
    >
      <LazyBoundary label={t("lazy.labels.conversation", "conversation")}>
        <LazyAgentSession
          ref={refs.agent}
          agentType="session"
          featureId={featureId}
          projectId={projectId}
          wsSessionId={sessionId}
          sessionId={controls.ws.sessionDbId ?? undefined}
          blocks={transcript.blocks}
          rootBlocks={transcript.rootBlocks}
          toolResultMap={transcript.toolResultMap}
          historyPrependDisplayOffset={transcript.historyPrependDisplayOffset}
          status={transcript.status}
          isCompacting={controls.ws.isCompacting}
          lifecycle={transcript.lifecycle}
          turnClock={transcript.turnClock}
          onSend={onSend}
          onStop={controls.ws.interrupt}
          disabled={hasAccessModes && controls.isAccessModePending}
          pendingPermission={controls.ws.pendingPermission}
          onPermissionDecision={callbacks.onPermissionDecision}
          isSubmittingPermission={controls.ws.isSubmittingPermission}
          pendingQuestions={
            controls.ws.pendingQuestions.length > 0 ? controls.ws.pendingQuestions : undefined
          }
          pendingQuestionRequestId={controls.ws.pendingRequestId}
          onAnswerSubmit={controls.ws.respondToQuestion}
          permissionMode={controls.ws.permissionMode}
          enabledOptInModes={controls.enabledOptInModes}
          providerModes={controls.providerModes}
          providerAccessModes={controls.providerAccessModes}
          accessMode={hasAccessModes ? controls.accessMode : undefined}
          accessModeDefault={hasAccessModes ? controls.accessModeDefault : undefined}
          isAccessModePending={hasAccessModes ? controls.isAccessModePending : false}
          onAccessModeChange={hasAccessModes ? controls.handleAccessModeChange : undefined}
          agentCatalog={controls.agentCatalog}
          onPermissionModeToggle={controls.handlePermissionModeToggle}
          onPermissionModeSet={controls.handlePermissionModeSet}
          modelSupportsAutoMode={controls.modelSupportsAutoMode}
          steeringAcknowledged={controls.steeringAcknowledged}
          pendingPlanApproval={controls.ws.pendingPlanApproval}
          onPlanApprove={controls.ws.approvePlan}
          onPlanRequestChanges={controls.ws.requestPlanChanges}
          onGateClose={callbacks.onGateClose}
          contextUsage={controls.ws.contextUsage}
          selection={controls.ws.currentSelection}
          onProviderChange={controls.ws.setProvider}
          onModelChange={callbacks.onModelChange}
          currentThinkingEffort={controls.ws.currentThinkingEffort}
          onThinkingEffortChange={callbacks.onThinkingEffortChange}
          fastMode={controls.ws.fastMode}
          onFastModeChange={callbacks.onFastModeChange}
          runtimeProvider={controls.ws.currentSelection?.providerId}
          runtimeSessionId={controls.ws.runtimeSessionId || undefined}
          sessionConfigControls={sessionConfigControls}
          slashCommandsOverride={data.session.slashCommands ?? NO_SLASH_COMMANDS}
          slashCommandsLoading={data.session.slashCommandsLoading ?? false}
          slashCommandsError={data.session.slashCommandsError ?? null}
          promptCommandPolicy={data.session.promptCommandPolicy}
          todos={agentVisible ? (data.session.todos ?? null) : null}
          disableShortcuts={!hotkeysEnabled}
          agentTabActive={agentVisible && hotkeysEnabled}
          claudeProfileSelection={controls.claudeProfile}
          historyGaps={transcript.historyGaps}
          onFillHistoryGap={controls.ws.fillHistoryGap}
          onLoadPromptTurn={controls.ws.loadPromptTurn}
          worktreeMode={controls.worktreeMode}
          onWorktreeModeChange={controls.setWorktreeMode}
          worktreeProjectId={projectId}
          worktreeDefaultBranch={data.defaultBranch}
          worktreeProjectPath={data.projectPath}
          worktreeSelectedBranch={controls.selectedBranch}
          onWorktreeBranchChange={controls.setSelectedBranch}
          openingPreview={args.openingPreview}
          className="h-full"
        />
      </LazyBoundary>
    </SessionInfoMcpServersProvider>
  );
}

/**
 * Fast mode, through the session command queue like the model and effort:
 * a runtime override for providers that take one, `fast_mode.set` otherwise.
 */
export function changeFastMode(
  controls: RuntimeChangeControls<"queueRuntimeOverride" | "setFastMode">,
  enabled: boolean,
): Promise<void> {
  if (controls.supportsConfigInheritance) {
    controls.ws.queueRuntimeOverride({ fast_mode: enabled });
    return Promise.resolve();
  }
  return controls.ws.setFastMode(enabled);
}

export function useAgentTab(args: UseSessionTabsArgs): FeatureTabDef {
  const { t } = useUiTranslation();
  const { sessionId, featureId, projectId, data, controls, refs, agentVisible, hotkeysEnabled } =
    args;
  const onSend = useAgentSendHandler({ sessionId, featureId, projectId, data, controls });
  const hasAccessModes = controls.providerAccessModes.length > 0;
  return useMemo(
    () => ({
      label: t("conversation.webSocketSessionAgentTab.agentTab", "Agent"),
      Icon: AgentIcon,
      shortcutId: "pane-agent",
      content: <AgentTabContent args={args} onSend={onSend} hasAccessModes={hasAccessModes} />,
    }),
    [
      agentVisible,
      args,
      controls,
      data,
      featureId,
      hotkeysEnabled,
      hasAccessModes,
      onSend,
      projectId,
      refs.agent,
      sessionId,
      t,
    ],
  );
}

function useAgentSendHandler(args: {
  sessionId: string;
  featureId: number;
  projectId: number;
  data: ReturnType<typeof useSessionFeatureData>;
  controls: ReturnType<typeof useSessionControls>;
}): (
  text: string,
  attachments?: PromptAttachmentPayload[],
  claudeProfile?: string,
  options?: Pick<PromptDispatchOptions, "source" | "messageUuid">,
) => Promise<void> {
  const { t } = useUiTranslation();
  const { featureId, projectId } = args;
  const queryClient = useQueryClient();
  const setFeatureSetting = useSetFeatureSetting();
  const checkoutMutateAsync = useCheckoutBranch().mutateAsync;
  const launchElsewhere = useLaunchOnMachine(featureId, projectId);
  // Read at send time: depending on `controls.ws` would rebuild this handler,
  // and so the composer's context, whenever a session setting changes.
  const latest = useLatestRef(args);
  return useCallback(
    async (text, attachments, claudeProfile, options) => {
      const { data, controls } = latest.current;
      if (text.trim() === "/clear") {
        controls.ws.clearSession();
        return;
      }
      if (isCompactActionPrompt(text, controls.compactAction)) {
        controls.ws.compactSession();
        return;
      }
      // Read at send time: the workspace does not subscribe to the transcript.
      const entry = useWsSessionStore.getState().sessions[latest.current.sessionId];
      const isFirstPrompt = isNewConversation(
        entry?.blocks.length ?? 0,
        entry?.historyLoadFailure != null,
      );
      const choice = resolveWorktreeChoice({
        mode: controls.worktreeMode,
        selectedBranch: controls.selectedBranch,
        defaultBranch: data.defaultBranch,
      });
      // The composer picked another machine: the conversation starts there.
      const { currentSelection: selection, permissionMode, accessMode } = controls.ws;
      const settings = {
        permissionMode,
        accessMode,
        thinkingEffort: controls.ws.currentThinkingEffort,
        claudeProfile: launchProfileForPrompt(controls, claudeProfile),
        fastMode: controls.ws.fastMode,
      };
      if (
        isFirstPrompt &&
        (await launchElsewhere({ text, attachments, choice, selection, settings }))
      )
        return;
      // First-prompt branch provisioning, done by the backend. `null`: the checkout failed.
      const branchSetup = isFirstPrompt
        ? await firstPromptBranchSetup({
            choice,
            projectId,
            featureId,
            queryClient,
            checkoutMutateAsync,
            setFeatureSetting,
          })
        : undefined;
      if (branchSetup === null) return;
      // Awaiting delivery keeps the composer pending while the session
      // initializes; a rejection hands the text back to the composer.
      try {
        const refusal = compactionSendRefusal(controls.ws.isCompacting, {
          attachments,
          source: options?.source,
        });
        if (refusal) throw refusal;
        await controls.ws.deliverPrompt(text, {
          attachments,
          branchSetup,
          claudeProfile: claudeProfile ?? claudeProfileForPrompt(controls),
          source: options?.source,
          messageUuid: options?.messageUuid,
        });
      } catch (error) {
        // A widget's answer says it under the widget instead.
        if (!options?.source) {
          toastError(
            error,
            t("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
          );
        }
        throw error;
      }
    },
    [
      checkoutMutateAsync,
      featureId,
      latest,
      launchElsewhere,
      projectId,
      queryClient,
      setFeatureSetting,
      t,
    ],
  );
}

export function handleModelChange(
  nextProviderId: string,
  modelId: string,
  controls: RuntimeChangeControls<
    "currentSelection" | "queueRuntimeOverride" | "setModel" | "setProvider"
  >,
): void {
  // `provider.set` is rejected once the session is active, so it is reserved
  // for cross-provider picks that genuinely need the atomic switch. A plain
  // model change on the same provider goes through `model.set`, which stays
  // legal mid-conversation.
  const currentProviderId = controls.ws.currentSelection?.providerId;
  if (currentProviderId !== undefined && currentProviderId === nextProviderId) {
    if (controls.supportsConfigInheritance) {
      controls.ws.queueRuntimeOverride({ model: modelId });
    } else controls.ws.setModel(modelId, nextProviderId);
  } else {
    controls.ws.setProvider(nextProviderId, modelId);
  }

  // The thinking level is not sent from here: the backend resumes the target
  // model's last-used level (or its default) as part of the model/provider
  // change, so the client never guesses it.
}
