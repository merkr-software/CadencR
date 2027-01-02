import {
  useCallback,
  useEffect,
  useRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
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
import { usePluginTabsAhead } from "@/components/plugin-tabs/usePluginTabDefs";
import { PluginTabAddMenu } from "@/components/plugin-tabs/PluginTabAddMenu";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import type { TabKind } from "@/stores/feature-layout-schema";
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
  ProvisionalConversationProvider,
  useProvisionalConversation,
  type ProvisionalConversation,
} from "@/hooks/useProvisionalConversation";
import {
  focusTabTrigger,
  useFeatureBlockTabs,
  useOpenDiffFileInEditor,
  useSessionFeatureActions,
} from "./WebSocketSessionFeatureBlockLocalHooks";
import { useShownTabs, useTabsForStage } from "./WebSocketSessionFeatureBlockFocus";
import {
  useReopenInNewProject,
  useSessionPromptDropZone,
} from "./WebSocketSessionFeatureBlockSetup";

export interface WebSocketSessionFeatureBlockProps {
  sessionId: string;
  cwd: string;
  featureId: number;
  projectId: number;
  layoutFeatureId?: number;
  /** A pane of the agents page: no top bar, no splits, built-in tabs only. */
  embedded?: boolean;
  hotkeysEnabled?: boolean;
  /** Embedded only: the pane's title and controls, on the line of its tabs. */
  stripTitle?: ReactNode;
  stripActions?: ReactNode;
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
    const focusRequestedTarget = (): void => {
      // Answered once it has run: a request cancelled before its frame is made again.
      requestedFocusKeyRef.current = key;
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
  provisional: ProvisionalConversation | null;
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
  provisional,
}: SessionFeatureViewProps): ReactElement {
  const started = provisional === null;
  const {
    featureId,
    projectId,
    layoutFeatureId,
    embedded = false,
    hotkeysEnabled = true,
    stripTitle,
    stripActions,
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
  const customTabs = splitsEnabled && pluginTabsAvailable();
  usePluginTabsAhead(projectId, customTabs && !started);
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
            data-agent-prompt-id={promptDropTargetId}
            data-agent-dragover={agentDropZone.isDragging ? "true" : undefined}
            data-feature-chrome={embedded ? "embedded" : "standard"}
            onDragEnter={agentDropZone.onDragEnter}
            onDragLeave={agentDropZone.onDragLeave}
            onDrop={agentDropZone.onDrop}
            className="group/agent-section flex h-full min-h-0 flex-col outline-none"
          >
            <FeatureGitStatusSync featureId={featureId} enabled={gitMetadataEnabled} />
            {started && <ProjectSearchShortcuts {...props} />}
            {!embedded && (
              <FeatureTopBar
                featureId={featureId}
                projectId={projectId}
                mode="session"
                className="shrink-0"
                sessionId={props.sessionId}
                onRetryWorktreeSetup={data.handleRetryWorktreeSetup}
                provisional={!started}
              />
            )}
            <FeatureLayoutShell
              featureId={layoutFeatureId}
              tabs={tabs}
              agentOnly={!started}
              splitsEnabled={splitsEnabled}
              hotkeysEnabled={hotkeysEnabled}
              mountInactiveTabs={false}
              // Splits are off only in the phone layout and in embedded panes:
              // the phone's conversation tabs sit in a bottom bar.
              tabPlacement={!embedded && !splitsEnabled ? "bottom" : "top"}
              rootStripTitle={stripTitle}
              rootStripTabsEnd={
                customTabs && started ? (
                  <PluginTabAddMenu featureId={layoutFeatureId} projectId={projectId} />
                ) : undefined
              }
              rootStripActions={stripActions}
              onTerminalActivate={activateTerminal}
              onEditorActivate={activateEditor}
            />
          </section>
        </OpenDiffInEditorProvider>
      </LinkRoutingProvider>
    </WorkspaceGitContext>
  );
}

/** The search of the project's files, by content and by name. */
function ProjectSearchShortcuts({
  featureId,
  projectId,
  layoutFeatureId,
  embedded = false,
  hotkeysEnabled = true,
}: SessionFeatureViewProps["props"]): ReactElement {
  return (
    <>
      {!embedded && (
        <FeatureContentSearchShortcut
          featureId={featureId}
          projectId={projectId}
          layoutFeatureId={layoutFeatureId}
          enabled={hotkeysEnabled}
        />
      )}
      <EditorFuzzyShortcut featureId={featureId} projectId={projectId} enabled={hotkeysEnabled} />
    </>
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
  const { embedded = false, hotkeysEnabled = true } = props;
  const isMobile = useIsMobile();
  const splitsEnabled = !embedded && !isMobile;
  const { stage, provisional } = useProvisionalConversation(featureId, projectId, embedded);
  const started = provisional === null;
  const { focusedTabId, requestedFocusTab, requestedFocusPending, readiness, ...shown } =
    useShownTabs({
      layoutFeatureId,
      featureId,
      sessionId,
      embedded,
      splitsEnabled,
      requestedTab: props.requestedFocusTab,
      stage,
    });

  const data = useSessionFeatureData(sessionId, cwd, featureId, projectId, {
    embedded,
    gitMetadataEnabled: shown.gitMetadataEnabled || (embedded && focusedTabId === "editor"),
    projectLookupEnabled: readiness.workEnabled,
    provisional: provisional !== null,
  });
  useRefreshOnGitFocus(data.git, focusedTabId === "git");
  const controls = useSessionControls(sessionId, featureId, projectId, data.effectiveCwd, {
    agentCatalogEnabled: !embedded && readiness.workEnabled,
  });
  useReopenInNewProject(props, controls);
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
  useCliPendingFileOpen(featureId, !embedded && stage === "started", openDiffFileInEditor);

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

  const openTabs = useFeatureBlockTabs({
    sessionId,
    featureId,
    layoutFeatureId,
    projectId,
    data,
    controls,
    refs,
    agentVisible: shown.agentVisible,
    tabReady: readiness.tabReady,
    pluginTabsReady: readiness.workEnabled,
    hotkeysEnabled,
    sendFromGitTab,
    openAgentFileInEditor,
    pluginTabsEnabled: !embedded && stage !== "provisional",
  });
  const tabs = useTabsForStage(openTabs, { isProvisional: !started, embedded });

  return (
    <ProvisionalConversationProvider value={provisional}>
      <SessionFeatureView
        props={props}
        data={data}
        gitMetadataEnabled={shown.gitMetadataEnabled && started && data.git.hasGit === true}
        refs={refs}
        tabs={tabs}
        sectionRef={sectionRef}
        openDiffFileInEditor={openDiffFileInEditor}
        revealFileInFileManager={isDesktopShell() ? revealFile : undefined}
        promptDropTargetId={promptDropTargetId}
        agentDropZone={agentDropZone}
        splitsEnabled={splitsEnabled}
        provisional={provisional}
      />
    </ProvisionalConversationProvider>
  );
}
