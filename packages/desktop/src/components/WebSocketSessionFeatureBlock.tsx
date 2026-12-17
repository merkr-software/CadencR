import { useCallback, useEffect, useRef, type ReactElement, type RefObject } from "react";
import { EditorFuzzyShortcut } from "@/components/editor/EditorFuzzyShortcut";
import {
  OpenDiffInEditorProvider,
  type OpenDiffInEditor,
  type RevealFileInFileManager,
} from "@/components/diff/OpenDiffInEditorContext";
import { useRevealInFileManager } from "@/hooks/useFileTreeMutations";
import { isDesktopShell } from "@/lib/desktop-bridge";
import { LinkRoutingProvider } from "@/components/links/LinkRoutingProvider";
import { FeatureContentSearchShortcut } from "@/components/FeatureContentSearchShortcut";
import { useRefreshOnGitFocus, WorkspaceGitContext } from "@/hooks/useProjectGit";
import { FeatureGitStatusSync } from "@/components/FeatureGitStatusSync";
import { FeatureTopBar } from "@/components/FeatureTopBar";
import { FeatureLayoutProvider } from "@/components/feature-layout/FeatureLayoutContext";
import { FeatureLayoutShell } from "@/components/feature-layout/FeatureLayoutShell";
import { PluginTabAddMenu } from "@/components/plugin-tabs/PluginTabAddMenu";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import type { TabKind } from "@/stores/feature-layout-schema";
import {
  getFocusedTab,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { useRequestedFeatureFocus } from "@/hooks/useRequestedFeatureFocus";
import {
  useSessionControls,
  useSessionFeatureData,
  useSessionRefs,
  useWsSessionEffects,
  useWsSessionShortcuts,
} from "@/components/WebSocketSessionFeatureBlockHooks";
import { useCliPendingFileOpen } from "@/components/useCliPendingFileOpen";
import { useIsMobile } from "@/hooks/useIsMobile";
import {
  focusTabTrigger,
  useFeatureBlockTabs,
  useOpenDiffFileInEditor,
  useSessionFeatureActions,
} from "./WebSocketSessionFeatureBlockLocalHooks";
import {
  useNonAgentTabReadiness,
  useSessionPromptDropZone,
} from "./WebSocketSessionFeatureBlockSetup";

export interface WebSocketSessionFeatureBlockProps {
  sessionId: string;
  cwd: string;
  featureId: number;
  projectId: number;
  layoutFeatureId?: number;
  embedded?: boolean;
  hotkeysEnabled?: boolean;
  onActivate?: () => void;
  projectName?: string;
  featureTitle?: string;
  featureLabel?: string | null;
  lastActivityAt?: string | null;
  isPinned?: boolean;
  isPinPending?: boolean;
  onTogglePin?: () => void;
  onExclude?: () => void;
  requestedFocusTab?: TabKind;
}

function useRequestedTabFocus({
  layoutFeatureId,
  requestedFocusTab,
  requestedFocusPending,
  isMobile,
  refs,
  sectionRef,
}: {
  layoutFeatureId: number;
  requestedFocusTab: TabKind | undefined;
  requestedFocusPending: boolean;
  isMobile: boolean;
  refs: ReturnType<typeof useSessionRefs>;
  sectionRef: RefObject<HTMLElement | null>;
}): void {
  const requestedFocusKeyRef = useRef<string | null>(null);
  useEffect((): (() => void) | void => {
    if (!requestedFocusTab || requestedFocusPending) return;
    const key = `${layoutFeatureId}:${requestedFocusTab}`;
    if (requestedFocusKeyRef.current === key) return;
    requestedFocusKeyRef.current = key;
    const focusRequestedTarget = (): void => {
      if (requestedFocusTab === "agent" && !isMobile) refs.agent.current?.focusPromptBar();
      if (requestedFocusTab === "terminal") refs.terminal.current?.activate();
      if (requestedFocusTab === "editor") refs.editor.current?.focusActiveEditor();
      if (requestedFocusTab === "git" && sectionRef.current) {
        focusTabTrigger(sectionRef.current, layoutFeatureId, requestedFocusTab);
      }
    };
    const frame = requestAnimationFrame(focusRequestedTarget);
    return () => cancelAnimationFrame(frame);
  }, [
    isMobile,
    layoutFeatureId,
    refs.agent,
    refs.editor,
    refs.terminal,
    requestedFocusPending,
    requestedFocusTab,
    sectionRef,
  ]);
}

interface SessionFeatureViewProps {
  props: WebSocketSessionFeatureBlockProps & { layoutFeatureId: number };
  data: ReturnType<typeof useSessionFeatureData>;
  gitMetadataEnabled: boolean;
  refs: ReturnType<typeof useSessionRefs>;
  tabs: ReturnType<typeof useFeatureBlockTabs>;
  sectionRef: RefObject<HTMLElement | null>;
  openDiffFileInEditor: OpenDiffInEditor;
  revealFileInFileManager?: RevealFileInFileManager;
  promptDropTargetId: string;
  agentDropZone: ReturnType<typeof useSessionPromptDropZone>["agentDropZone"];
  splitsEnabled: boolean;
}

function SessionFeatureView({
  props,
  data,
  gitMetadataEnabled,
  refs,
  tabs,
  sectionRef,
  openDiffFileInEditor,
  revealFileInFileManager,
  promptDropTargetId,
  agentDropZone,
  splitsEnabled,
}: SessionFeatureViewProps): ReactElement {
  const {
    featureId,
    projectId,
    layoutFeatureId,
    embedded = false,
    hotkeysEnabled = true,
    onActivate,
  } = props;
  const { terminal, editor } = refs;
  // Stable, so the memo'd tab strip and phone tab bar skip stream re-renders.
  const activateTerminal = useCallback(
    () => requestAnimationFrame(() => terminal.current?.activate()),
    [terminal],
  );
  const activateEditor = useCallback(
    () => requestAnimationFrame(() => editor.current?.focusActiveEditor()),
    [editor],
  );
  return (
    <WorkspaceGitContext value={data.git}>
      <LinkRoutingProvider scopeId={featureId}>
        <OpenDiffInEditorProvider
          onOpenFileInEditor={openDiffFileInEditor}
          onRevealFileInFileManager={revealFileInFileManager}
        >
          <section
            ref={sectionRef}
            tabIndex={0}
            onFocusCapture={onActivate}
            onPointerDownCapture={onActivate}
            data-agent-prompt-id={promptDropTargetId}
            data-agent-dragover={agentDropZone.isDragging ? "true" : undefined}
            data-feature-chrome={embedded ? "embedded" : "standard"}
            onDragEnter={agentDropZone.onDragEnter}
            onDragLeave={agentDropZone.onDragLeave}
            onDrop={agentDropZone.onDrop}
            className="group/agent-section flex h-full min-h-0 flex-col outline-none"
          >
            <FeatureGitStatusSync featureId={featureId} enabled={gitMetadataEnabled} />
            {!embedded && (
              <FeatureContentSearchShortcut
                featureId={featureId}
                projectId={projectId}
                layoutFeatureId={layoutFeatureId}
                enabled={hotkeysEnabled}
              />
            )}
            <EditorFuzzyShortcut
              featureId={featureId}
              projectId={projectId}
              enabled={hotkeysEnabled}
            />
            <SessionFeatureTopBar
              featureId={featureId}
              projectId={projectId}
              embedded={embedded}
              data={data}
              projectName={props.projectName}
              featureTitle={props.featureTitle}
              featureLabel={props.featureLabel}
              lastActivityAt={props.lastActivityAt}
              isPinned={props.isPinned}
              isPinPending={props.isPinPending}
              onTogglePin={props.onTogglePin}
              onExclude={props.onExclude}
            />
            <FeatureLayoutShell
              featureId={layoutFeatureId}
              tabs={tabs}
              splitsEnabled={splitsEnabled}
              hotkeysEnabled={hotkeysEnabled}
              mountInactiveTabs={false}
              // Splits are off only in the phone layout and in embedded cards:
              // the phone's conversation tabs sit in a bottom bar.
              tabPlacement={!embedded && !splitsEnabled ? "bottom" : "top"}
              rootStripActions={
                splitsEnabled && pluginTabsAvailable() ? (
                  <PluginTabAddMenu featureId={layoutFeatureId} projectId={projectId} />
                ) : undefined
              }
              onTerminalActivate={activateTerminal}
              onEditorActivate={activateEditor}
            />
          </section>
        </OpenDiffInEditorProvider>
      </LinkRoutingProvider>
    </WorkspaceGitContext>
  );
}

export function WebSocketSessionFeatureBlock(
  props: WebSocketSessionFeatureBlockProps,
): ReactElement {
  const layoutFeatureId = props.layoutFeatureId ?? props.featureId;
  return (
    <FeatureLayoutProvider
      featureId={layoutFeatureId}
      hotkeysEnabled={props.hotkeysEnabled ?? true}
    >
      <WebSocketSessionFeatureBody {...props} layoutFeatureId={layoutFeatureId} />
    </FeatureLayoutProvider>
  );
}

function WebSocketSessionFeatureBody(
  props: WebSocketSessionFeatureBlockProps & { layoutFeatureId: number },
): ReactElement {
  const { sessionId, cwd, featureId, projectId, layoutFeatureId } = props;
  const { embedded = false, hotkeysEnabled = true, requestedFocusTab } = props;
  const isMobile = useIsMobile();
  const splitsEnabled = !embedded && !isMobile;
  // Primitive slices only: the whole layout state changes on every pane focus
  // and resize, and this block renders the entire workspace.
  const layoutOf = selectFeatureLayout(layoutFeatureId);
  const focusedTabId = useFeatureLayoutStore((s) => getFocusedTab(layoutOf(s)) ?? "agent");
  const gitVisible = useFeatureLayoutStore((s) => isTabVisible(layoutOf(s), "git"));
  const agentVisible = useFeatureLayoutStore((s) => isTabVisible(layoutOf(s), "agent"));
  const requestedFocusPending = useRequestedFeatureFocus(layoutFeatureId, requestedFocusTab);
  const readiness = useNonAgentTabReadiness({
    embedded,
    featureId,
    focusedTabId,
    requestedFocusTab,
    requestedFocusPending,
    sessionId,
  });

  const gitMetadataEnabled = readiness.workEnabled && (!embedded || gitVisible);
  const data = useSessionFeatureData(sessionId, cwd, featureId, projectId, {
    embedded,
    gitMetadataEnabled: gitMetadataEnabled || (embedded && focusedTabId === "editor"),
    projectLookupEnabled: readiness.workEnabled,
  });
  useRefreshOnGitFocus(data.git, focusedTabId === "git");
  const controls = useSessionControls(sessionId, featureId, projectId, data.effectiveCwd, {
    loadPersistedState: !embedded,
    agentCatalogEnabled: !embedded && readiness.workEnabled,
  });
  const refs = useSessionRefs();
  const sectionRef = useRef<HTMLElement>(null);
  const { openInPlace: openDiffFileInEditor, openBesideAgent: openAgentFileInEditor } =
    useOpenDiffFileInEditor({
      projectId,
      featureId,
      layoutFeatureId,
      rootPath: data.effectiveCwd || data.projectPath || cwd,
      refs,
    });
  const revealFile = useRevealInFileManager(projectId, featureId);
  const revealFileInFileManager = isDesktopShell() ? revealFile : undefined;
  useCliPendingFileOpen(featureId, !embedded, openDiffFileInEditor);

  const { sendFromGitTab } = useSessionFeatureActions({ layoutFeatureId, controls, refs });

  useWsSessionEffects({
    sessionId,
    cwd,
    featureId,
    data,
    controls,
    refs,
    focusedTabId,
    hotkeysEnabled,
    // Avoid opening the on-screen keyboard before mobile users read the transcript.
    autoFocusPrompt: !embedded && !requestedFocusPending && !isMobile,
    autoInitSession: !embedded,
  });
  useRequestedTabFocus({
    layoutFeatureId,
    requestedFocusTab,
    requestedFocusPending,
    isMobile,
    refs,
    sectionRef,
  });
  useWsSessionShortcuts({ controls, hotkeysEnabled });

  const { agentDropZone, promptDropTargetId } = useSessionPromptDropZone(sessionId, featureId);

  const tabs = useFeatureBlockTabs({
    sessionId,
    featureId,
    layoutFeatureId,
    projectId,
    data,
    controls,
    refs,
    agentVisible,
    tabReady: readiness.tabReady,
    pluginTabsReady: readiness.workEnabled,
    hotkeysEnabled,
    sendFromGitTab,
    openAgentFileInEditor,
    pluginTabsEnabled: !embedded,
    openingPreview: !embedded,
  });

  return (
    <SessionFeatureView
      props={props}
      data={data}
      gitMetadataEnabled={gitMetadataEnabled && data.git.hasGit === true}
      refs={refs}
      tabs={tabs}
      sectionRef={sectionRef}
      openDiffFileInEditor={openDiffFileInEditor}
      revealFileInFileManager={revealFileInFileManager}
      promptDropTargetId={promptDropTargetId}
      agentDropZone={agentDropZone}
      splitsEnabled={splitsEnabled}
    />
  );
}

interface SessionFeatureTopBarProps {
  featureId: number;
  projectId: number;
  embedded: boolean;
  data: ReturnType<typeof useSessionFeatureData>;
  projectName?: string;
  featureTitle?: string;
  featureLabel?: string | null;
  lastActivityAt?: string | null;
  isPinned?: boolean;
  isPinPending?: boolean;
  onTogglePin?: () => void;
  onExclude?: () => void;
}

function SessionFeatureTopBar({
  featureId,
  projectId,
  embedded,
  data,
  projectName,
  featureTitle,
  featureLabel,
  lastActivityAt,
  isPinned,
  isPinPending,
  onTogglePin,
  onExclude,
}: SessionFeatureTopBarProps): ReactElement {
  return (
    <FeatureTopBar
      featureId={featureId}
      projectId={projectId}
      mode="session"
      className={embedded ? "" : "shrink-0"}
      wsWorktreeStatus={embedded ? data.worktreeStatus : data.session.worktreeStatus}
      wsWorktreeBranch={embedded ? data.worktreeBranch : data.session.worktreeBranch}
      wsWorktreeSetupOutput={data.session.worktreeSetupOutput}
      wsWorktreeError={data.session.worktreeError}
      onRetryWorktreeSetup={data.handleRetryWorktreeSetup}
      showCustomActions={!embedded}
      showSidebarChrome={!embedded}
      draggable={!embedded}
      projectName={projectName}
      titleOverride={featureTitle}
      labelOverride={featureLabel}
      lastActivityAt={lastActivityAt}
      isPinned={isPinned}
      isPinPending={isPinPending}
      onTogglePin={onTogglePin}
      onExclude={onExclude}
      hideEmbeddedWorktreeSetup={embedded}
    />
  );
}
