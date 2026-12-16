import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AgentIcon } from "@/components/AgentIcon";
import { LazyAgentSession } from "@/components/lazy/agent-session-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { SessionInfoMcpServersProvider } from "@/components/agent-session/McpServersRow";
import { isNewConversation } from "@/hooks/ws-session-snapshot";
import { resolveWorktreeChoice } from "@/lib/worktree-mode";
import { toastError } from "@/lib/api-errors";
import {
  requirePromptPlacement,
  checkoutSelectedBranch,
  saveWorktreeChoice,
} from "@/components/worktree-send-helpers";
import type { FirstPromptBranchSetup, PromptDispatchOptions } from "@/lib/ws-envelope";
import type { FeatureTabDef } from "@/components/feature-layout/types";
import { useCheckoutBranch, useSetFeatureSetting } from "@/api/generated";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import {
  claudeProfileForPrompt,
  type useSessionControls,
  type useSessionFeatureData,
} from "@/components/WebSocketSessionFeatureBlockHooks";
import { isCompactActionPrompt } from "@/lib/provider-host-capabilities";
import type { UseSessionTabsArgs } from "./WebSocketSessionFeatureBlockTabs";

import type { AgentSessionProps, SessionConfigControls } from "./agent-session/types";
import { useSessionTranscript } from "@/hooks/useWebSocketSession";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { applyThinkingEffort } from "@/components/sessionThinkingEffort";

type SessionControls = ReturnType<typeof useSessionControls>;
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
          needsFolderChoice={data.needsFolderChoice}
          disabled={
            data.needsFolderChoice ||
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
export function changeFastMode(controls: SessionControls, enabled: boolean): Promise<void> {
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
      let branchSetup: FirstPromptBranchSetup | undefined;
      requirePromptPlacement(data.git, isFirstPrompt, data.needsFolderChoice);
      if (isFirstPrompt && data.git.branch) {
        const choice = resolveWorktreeChoice({
          mode: controls.worktreeMode,
          selectedBranch: controls.selectedBranch,
          defaultBranch: data.git.branch,
        });
        if (choice.backendMode === "skip") {
          // "On branch": run in the project folder, switching to the picked
          // branch first when it differs from the current one.
          if (choice.checkout != null) {
            const ok = await checkoutSelectedBranch({
              branch: choice.checkout,
              projectId,
              featureId,
              queryClient,
              checkoutMutateAsync,
            });
            if (!ok) return;
          }
        } else if (choice.backendMode === "project_branch") {
          // "From branch": the backend forks a project-path branch named after
          // the feature once it has auto-named — no worktree, no pre-send git op.
          branchSetup = { kind: "project_branch", base: choice.base };
        } else if (choice.backendMode === "new") {
          // The prompt carries the choice: the service records it before
          // provisioning, with no settings round trip ahead of the send.
          branchSetup = { kind: "new_worktree", baseBranch: choice.baseBranch };
        } else {
          // Reusing a branch persists its settings before send (the service
          // validates the branch) so `ensure_worktree` reads them. A failure
          // throws + aborts.
          await saveWorktreeChoice({ choice, featureId, setFeatureSetting });
          branchSetup = { kind: "worktree" };
        }
      }
      // Awaiting delivery keeps the composer pending while the session
      // initializes; a rejection hands the text back to the composer.
      try {
        if (controls.ws.isCompacting && attachments?.length) {
          throw new Error(
            translateUi(
              "conversation.webSocketSessionAgentTab.keepAttachmentsInTheComposerUntilCompactionFinishes",
              "Keep attachments in the composer until compaction finishes.",
            ),
          );
        }
        // The service would refuse it: only typed prompts wait out a compaction.
        if (controls.ws.isCompacting && options?.source) {
          throw new Error(
            translateUi(
              "conversation.webSocketSessionAgentTab.submitAgainAfterCompaction",
              "Compaction is in progress. Submit again once it finishes.",
            ),
          );
        }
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
    [checkoutMutateAsync, featureId, latest, projectId, queryClient, setFeatureSetting, t],
  );
}

export function handleModelChange(
  nextProviderId: string,
  modelId: string,
  controls: ReturnType<typeof useSessionControls>,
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
