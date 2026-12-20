import type { HistoryGapFillDirection } from "@/stores/ws-history-gaps";
import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  forwardRef,
  memo,
  type Ref,
  type RefObject,
} from "react";
import type { AgentPromptBarHandle } from "../AgentPromptBar";
import { useGetFeatureWorkingDir } from "../../api/generated";
import { useAgentCatalog } from "../../api/agentRuntime";
import type { AgentSessionProps, AgentSessionHandle } from "./types";
import { shallowEqualSkipFunctions } from "./shallowEqualSkipFunctions";
import { useAgentSessionScroll } from "./useAgentSessionScroll";
import { useAgentSessionModelAndProfile } from "./useAgentSessionModelAndProfile";
import { useAgentSessionMetaVisibility } from "./useAgentSessionMetaVisibility";
import { useAgentSessionDisplay } from "./useAgentSessionDisplay";
import type { StartJump } from "./agent-session-scroll-utils";
import type { MetaBarHandle } from "./MetaBar";
import { useAutoScrollShortcut } from "./useAutoScrollShortcut";
import { AgentImageScope } from "@/components/AgentMarkdownImage";
import { useProjectName } from "@/hooks/useProjectColor";
import { useSetting } from "@/hooks/useSetting";
import { useMessageNavigatorDisplay } from "./useMessageNavigatorDisplay";
import {
  AGENT_SUMMARY_MODE_SETTING_KEY,
  AGENT_VERBOSITY_SETTING_KEY,
  parseAgentSummaryMode,
  parseAgentVerbosityMode,
} from "@/lib/agent-verbosity";
import { AgentSessionComposer } from "./AgentSessionComposer";
import { AgentSessionPersistenceNotice } from "./AgentSessionPersistenceNotice";
import { ContentCompactedNotice } from "./ContentCompactedNotice";
import { AgentSessionHistoryFailure } from "./AgentSessionHistoryFailure";
import { AgentSessionStreamNotice } from "./AgentSessionStreamNotice";
import { AgentSessionFrame } from "./AgentSessionFrame";
import { AgentSessionStreamContent } from "./AgentSessionStreamContent";
import { AgentSessionScope } from "./AgentSessionScope";
import { UiAskGate } from "@/components/generative-ui/UiAskGate";
import { BranchConfirmDialog } from "./BranchConfirmDialog";
import { useAgentSessionBranchEffects } from "./useAgentSessionBranchEffects";
import { useAgentSessionImperativeHandle } from "./useAgentSessionImperativeHandle";
import { SubagentCards } from "./subagent-cards";
import type { SubagentLink } from "./subagent-reveal";

function useAgentSessionCollapsible(props: AgentSessionProps, ref: Ref<AgentSessionHandle>) {
  const { status, open: controlledOpen, onToggle, wsSessionId } = props;
  const promptBarRef = useRef<AgentPromptBarHandle>(null);
  const metaBarRef = useRef<MetaBarHandle>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  const [internalOpen, setInternalOpen] = useState(true);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : internalOpen;

  // Auto-open when agent starts running (uncontrolled mode only)
  useEffect(() => {
    if (status !== "idle" && !isControlled) {
      setInternalOpen(true);
    }
  }, [status, isControlled]);

  useAgentSessionImperativeHandle(ref, promptBarRef, containerRef, headerRef, isOpen);

  // Rewind/Fork store reactions (draft prefill + navigate to a new fork),
  // scoped to this session and consumed once each.
  useAgentSessionBranchEffects(wsSessionId, promptBarRef);

  const handleToggle = useCallback(() => {
    if (onToggle) onToggle();
    else setInternalOpen((prev) => !prev);
  }, [onToggle]);

  const handleCollapse = useCallback(() => {
    handleToggle();
    requestAnimationFrame(() => headerRef.current?.focus());
  }, [handleToggle]);

  return {
    promptBarRef,
    metaBarRef,
    containerRef,
    headerRef,
    isOpen,
    handleToggle,
    handleCollapse,
  };
}

function useAgentSessionScrollAndCatalog(props: AgentSessionProps) {
  const {
    blocks,
    featureId,
    projectId,
    wsSessionId,
    agentCatalog: providedAgentCatalog,
    historyGaps,
    onFillHistoryGap,
    agentTabActive = true,
    disableShortcuts,
  } = props;

  const fallbackAgentCatalog = useAgentCatalog({ enabled: providedAgentCatalog == null });
  const agentCatalog = providedAgentCatalog ?? fallbackAgentCatalog;
  const cwdQuery = useGetFeatureWorkingDir(
    featureId ?? 0,
    { project_id: projectId ?? 0 },
    { query: { enabled: featureId != null && projectId != null } },
  );
  const projectPath = cwdQuery.data?.path ?? undefined;

  const verbosityMode = parseAgentVerbosityMode(useSetting(AGENT_VERBOSITY_SETTING_KEY).value);
  const summaryMode = parseAgentSummaryMode(useSetting(AGENT_SUMMARY_MODE_SETTING_KEY).value);
  const navigatorDisplay = useMessageNavigatorDisplay();
  const fillGap = onFillHistoryGap
    ? (
        gapId: string,
        direction: HistoryGapFillDirection,
        shouldContinue: () => boolean,
      ): Promise<void> =>
        onFillHistoryGap(gapId, direction, {
          displayMode: { summaryMode, compactMode: verbosityMode === "compact" },
          shouldContinue,
        })
    : undefined;
  const scroll = useAgentSessionScroll({
    blocks,
    conversationKey: wsSessionId ?? null,
    liveOutput: props.status === "agent",
    historyGaps,
    onFillGap: fillGap,
  });
  useAutoScrollShortcut({
    enabled: agentTabActive && !disableShortcuts,
    onEnableAutoScroll: scroll.scrollToBottom,
  });

  const { startJump, holdHistoryFills } = scroll;
  const { onLoadPromptTurn } = props;
  const compactMode = verbosityMode === "compact";
  const messageNavigator = useMemo(() => {
    // A hidden agent tab keeps streaming: skip the navigator's per-delta work there.
    const shown = navigatorDisplay.rail || navigatorDisplay.stickyPrompt;
    if (!shown || !agentTabActive || !onLoadPromptTurn) return null;
    const loadPromptTurn = (messageDbId: number): Promise<boolean> => {
      // No gap fill may move the prompt's gap while its turn loads. Once it
      // has, the jump it leads to (a render later) takes over the hold.
      const release = holdHistoryFills();
      return onLoadPromptTurn(messageDbId, { summaryMode, compactMode }).then(
        (found) => {
          requestAnimationFrame(() => requestAnimationFrame(release));
          return found;
        },
        (error: unknown) => {
          release();
          throw error;
        },
      );
    };
    return { startJump, loadPromptTurn, display: navigatorDisplay };
  }, [
    navigatorDisplay,
    agentTabActive,
    startJump,
    holdHistoryFills,
    onLoadPromptTurn,
    summaryMode,
    compactMode,
  ]);

  return { agentCatalog, projectPath, verbosityMode, summaryMode, messageNavigator, scroll };
}

/**
 * The session context its transcript and composer share, and the link behind
 * the composer's agent list: the transcript reports its cards and reveals one.
 */
function useAgentSessionContextValue(
  { wsSessionId, featureId, projectId }: AgentSessionProps,
  metaBarRef: RefObject<MetaBarHandle | null>,
  startJump: StartJump,
) {
  const projectName = useProjectName(projectId);
  const sendRef = useRef<((text: string) => void) | null>(null);
  const [cards] = useState(() => new SubagentCards());
  const subagentLink = useMemo<SubagentLink>(() => ({ cards, startJump }), [cards, startJump]);
  const agentSessionContextValue = useMemo(
    () => ({
      wsSessionId: wsSessionId ?? null,
      featureId: featureId ?? null,
      projectName,
      sendPrompt: (text: string) => sendRef.current?.(text),
      openModelPicker: () => metaBarRef.current?.openModelPicker(),
    }),
    [featureId, metaBarRef, projectName, wsSessionId],
  );
  return { sendRef, subagentLink, agentSessionContextValue };
}

function useAgentSessionState(props: AgentSessionProps, ref: Ref<AgentSessionHandle>) {
  const { blocks, status, pendingQuestions, collapsible = false, pendingPlanApproval } = props;
  const {
    promptBarRef,
    metaBarRef,
    containerRef,
    headerRef,
    isOpen,
    handleToggle,
    handleCollapse,
  } = useAgentSessionCollapsible(props, ref);
  const { agentCatalog, projectPath, verbosityMode, summaryMode, messageNavigator, scroll } =
    useAgentSessionScrollAndCatalog(props);
  const { sendRef, subagentLink, agentSessionContextValue } = useAgentSessionContextValue(
    props,
    metaBarRef,
    scroll.startJump,
  );
  const {
    isAgentWorking,
    isTurnActive,
    streamLifecycle,
    workingLabel,
    workingClock,
    badge,
    IconComponent,
    displayLabel,
  } = useAgentSessionDisplay(props);
  const isIdle = status === "idle" && blocks.length === 0;
  const shouldShowPromptBar = collapsible
    ? !!pendingPlanApproval ||
      status !== "idle" ||
      blocks.length > 0 ||
      !!(pendingQuestions && pendingQuestions.length > 0)
    : true;
  const {
    model,
    isClaudeProvider,
    profile,
    handleSend,
    sendUiSubmission,
    visibleProviders,
    isFastModePending,
    handleFastModeChange,
  } = useAgentSessionModelAndProfile(props, agentCatalog.data, scroll.scrollToBottom);
  useEffect(() => {
    sendRef.current = (text) => {
      Promise.resolve(handleSend(text)).catch(() => {
        // The send handler already toasted the failure.
      });
    };
  }, [handleSend]);
  const { showWorktreeChip, showClaudeProfileSelector, showAutoScrollChip, hasMeta } =
    useAgentSessionMetaVisibility(props, isClaudeProvider, shouldShowPromptBar);
  return {
    promptBarRef,
    metaBarRef,
    containerRef,
    headerRef,
    projectPath,
    agentSessionContextValue,
    handleToggle,
    handleCollapse,
    isOpen,
    isAgentWorking,
    isTurnActive,
    streamLifecycle,
    workingLabel,
    workingClock,
    verbosityMode,
    summaryMode,
    messageNavigator,
    subagentLink,
    scroll,
    isIdle,
    shouldShowPromptBar,
    model,
    visibleProviders,
    isClaudeProvider,
    profile,
    handleSend,
    sendUiSubmission,
    isFastModePending,
    handleFastModeChange,
    showWorktreeChip,
    showClaudeProfileSelector,
    showAutoScrollChip,
    hasMeta,
    badge,
    IconComponent,
    displayLabel,
  };
}

export const AgentSession = memo(
  forwardRef<AgentSessionHandle, AgentSessionProps>(function AgentSession(props, ref) {
    const s = useAgentSessionState(props, ref);

    const streamContent = (
      <AgentSessionStreamContent
        blocks={props.blocks}
        rootBlocks={props.rootBlocks}
        toolResultMap={props.toolResultMap}
        isAgentWorking={s.isAgentWorking}
        turnActive={s.isTurnActive}
        lifecycle={s.streamLifecycle}
        workingLabel={s.workingLabel}
        workingClock={s.workingClock}
        projectPath={s.projectPath}
        scroll={s.scroll}
        historyPrependDisplayOffset={props.historyPrependDisplayOffset}
        historyGaps={props.historyGaps}
        verbosityMode={s.verbosityMode}
        summaryMode={s.summaryMode}
        searchEnabled={(props.agentTabActive ?? true) && !props.disableShortcuts}
        messageNavigator={s.messageNavigator}
        openingPreview={props.openingPreview}
      />
    );

    const bottomSection = (
      <>
        {s.isIdle ? null : (
          <AgentSessionHistoryFailure sessionId={props.wsSessionId} variant="notice" />
        )}
        <AgentSessionPersistenceNotice sessionId={props.wsSessionId} />
        <AgentSessionStreamNotice sessionId={props.wsSessionId} />
        <UiAskGate featureId={props.featureId} />
        <AgentSessionComposer
          sessionProps={props}
          promptBarRef={s.promptBarRef}
          metaBarRef={s.metaBarRef}
          onSend={s.handleSend}
          onToggleAutoScroll={s.scroll.scrollToBottom}
          onCollapse={s.handleCollapse}
          shouldShowPromptBar={s.shouldShowPromptBar}
          hasMeta={s.hasMeta}
          showAutoScrollChip={s.showAutoScrollChip}
          autoScrollEnabled={s.scroll.autoScrollEnabled}
          showWorktreeChip={s.showWorktreeChip}
          activeProviderId={s.model.activeProviderId}
          models={s.model.visibleModels}
          providers={s.visibleProviders}
          canChangeProvider={s.model.canChangeProvider}
          supportedThinkingEfforts={s.model.supportedThinkingEfforts}
          supportsFastMode={s.model.supportsFastMode}
          isFastModePending={s.isFastModePending}
          onFastModeChange={s.handleFastModeChange}
          projectPath={s.projectPath}
          isAgentWorking={s.isAgentWorking}
          agentTabActive={props.agentTabActive ?? true}
          collapsible={props.collapsible ?? false}
          showClaudeProfileSelector={s.showClaudeProfileSelector}
          claudeProfile={s.profile.selectedClaudeProfile}
          claudeProfiles={s.profile.claudeProfiles}
          claudeProfilesLoading={s.profile.claudeProfilesLoading}
          claudeProfilesError={s.profile.claudeProfilesError}
          onClaudeProfileChange={s.profile.handleClaudeProfileChange}
          activeClaudeProfile={s.profile.activeClaudeProfile}
        />
      </>
    );

    return (
      <AgentSessionScope state={s} blocks={props.blocks}>
        {props.wsSessionId && <BranchConfirmDialog wsSessionId={props.wsSessionId} />}
        <AgentSessionFrame
          containerRef={s.containerRef}
          headerRef={s.headerRef}
          collapsible={props.collapsible ?? false}
          className={props.className}
          navAgentIndex={props.navAgentIndex}
          maximized={props.maximized}
          isOpen={s.isOpen}
          isIdle={s.isIdle}
          status={props.status}
          blocks={props.blocks}
          streamContent={
            <AgentImageScope featureId={props.featureId}>{streamContent}</AgentImageScope>
          }
          topContent={<ContentCompactedNotice composerRef={s.promptBarRef} />}
          bottomContent={bottomSection}
          onToggle={s.handleToggle}
          IconComponent={s.IconComponent}
          badge={s.badge}
          displayLabel={s.displayLabel}
          onMarkDone={props.onMarkDone}
          resumable={props.resumable}
          onResume={props.onResume}
          canDelete={props.canDelete}
          onDelete={props.onDelete}
          onToggleMaximize={props.onToggleMaximize}
          wsSessionId={props.wsSessionId}
        />
      </AgentSessionScope>
    );
  }),
  shallowEqualSkipFunctions,
);
