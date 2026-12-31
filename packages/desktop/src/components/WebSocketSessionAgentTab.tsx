import { useUiTranslation } from "@/lib/i18n/ui";
import { useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import { LazyAgentSession } from "@/components/lazy/agent-session-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { SessionInfoMcpServersProvider } from "@/components/agent-session/McpServersRow";
import type { FeatureTabDef } from "@/components/feature-layout/types";
import { type useSessionControls } from "@/components/WebSocketSessionFeatureBlockHooks";
import type { UseSessionTabsArgs } from "./WebSocketSessionFeatureBlockTabs";

import type { AgentSessionProps, SessionConfigControls } from "./agent-session/types";
import { useProvisional } from "@/hooks/useProvisionalConversation";
import { useSessionTranscript } from "@/hooks/useWebSocketSession";
import { applyThinkingEffort } from "@/components/sessionThinkingEffort";
import { useAgentSendHandler } from "./useAgentSendHandler";
import { trackFeature } from "@/lib/feature-usage";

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

function worktreeProps({ data, controls, projectId }: UseSessionTabsArgs) {
  if (!data.git.branch) return {};
  return {
    worktreeMode: controls.worktreeMode,
    onWorktreeModeChange: controls.setWorktreeMode,
    worktreeProjectId: projectId,
    worktreeDefaultBranch: data.git.branch,
    worktreeProjectPath: data.projectPath,
    worktreeSelectedBranch: controls.selectedBranch,
    onWorktreeBranchChange: controls.setSelectedBranch,
  };
}

function AgentTabContent({
  args,
  onSend,
  hasAccessModes,
}: {
  args: UseSessionTabsArgs;
  onSend: AgentSessionProps["onSend"];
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
  const isChangingProject = useProvisional()?.isChanging ?? false;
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
          status={transcript.status}
          isCompacting={controls.ws.isCompacting}
          lifecycle={transcript.lifecycle}
          turnClock={transcript.turnClock}
          onSend={onSend}
          onStop={controls.ws.interrupt}
          needsFolderChoice={data.needsFolderChoice}
          disabled={
            data.needsFolderChoice ||
            isChangingProject ||
            (hasAccessModes && controls.isAccessModePending) ||
            (data.session.isNewConversation !== false && data.git.hasGit === undefined)
          }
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
          {...worktreeProps(args)}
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
  if (enabled) trackFeature("fast_mode");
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
  const onSend = useAgentSendHandler(args);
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

export function handleModelChange(
  nextProviderId: string,
  modelId: string,
  controls: RuntimeChangeControls<
    "currentSelection" | "queueRuntimeOverride" | "setModel" | "setProvider"
  >,
): void {
  trackFeature("model_change");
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
