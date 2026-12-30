import { memo, useState, useCallback, useMemo, forwardRef, type ReactElement } from "react";
import { useAddSelectionToPrompt } from "./useAddSelectionToPrompt";
import { useScopedGlobalShortcutById, useScopedShortcut } from "@/hooks/useShortcut";
import { isInCodeMirrorEditor } from "@/lib/shortcuts/dom-targets";
import { useEditorState } from "@/hooks/useEditorState";
import { useEditorStore, type EditorSplitNode } from "@/stores/editor-store";
import { useFeatureLayoutContext } from "@/components/feature-layout/FeatureLayoutContext";
import {
  getFocusedTab,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { useFeatureWorktreePath } from "@/hooks/useFeatureWorktreePath";
import { useSetting } from "@/hooks/useSetting";
import { useIsMobile } from "@/hooks/useIsMobile";
import { EditorSidebarLayout } from "./EditorSidebarLayout";
import EditorSplitTree from "./EditorSplitTree";
import EditorSubTabs from "./EditorSubTabs";
import { EditorTreeHeader, EditorTreeToggle } from "./EditorTreeHeader";
import FileTree from "./FileTree";
import FileSearchDialog from "./FileSearchDialog";
import { useEditorLeaveGuard } from "./useEditorLeaveGuard";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import {
  ConfirmedConflictPathsProvider,
  useConfirmedConflictPaths,
} from "./useAutoConflictResolution";
import { EditorLeaveDialog } from "./EditorLeaveDialog";
import { useFeatureEditorEffects } from "./useFeatureEditorEffects";
import { useEditorBackend } from "@/hooks/useEditorBackend";
import type { EditorTarget } from "@/lib/editors/editor-registry";
import { rememberFeatureProject } from "@/lib/plugin-tabs/feature-projects";
import { useEffect } from "react";
import { useEditorFocusState } from "./useEditorFocusState";
import { SelectedEditorSurface } from "./SelectedEditorSurface";
import { rememberEditorSurface } from "@/lib/editors/editor-navigation-store";

interface FeatureEditorTabProps {
  featureId: number;
  projectId: number;
  projectPath: string;
  focusedOverride?: boolean;
}

export interface FeatureEditorTabHandle {
  /** Call before leaving the editor tab. Calls `proceed` if allowed. */
  requestLeave: (proceed: () => void) => void;
  focusActiveEditor: () => void;
}

const EDITOR_SIDEBAR_COLLAPSED_SETTING = "editor_sidebar_collapsed";

type EditorFocusState = ReturnType<typeof useEditorFocusState>;

type EditorLeaveGuard = ReturnType<typeof useEditorLeaveGuard>;

function useEditorNavigationShortcuts({
  featureId,
  handleToggleSidebar,
  isEditorFocused,
  navigatePane,
}: {
  featureId: number;
  handleToggleSidebar: () => void;
  isEditorFocused: boolean;
  navigatePane: ReturnType<typeof useEditorStore.getState>["navigatePane"];
}): void {
  useScopedGlobalShortcutById(
    "editor-toggle-sidebar",
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) handleToggleSidebar();
    },
    "editor",
    { enabled: isEditorFocused },
  );
  const usePaneShortcut = (
    id:
      | "editor-nav-pane-left"
      | "editor-nav-pane-right"
      | "editor-nav-pane-up"
      | "editor-nav-pane-down",
    direction: "left" | "right" | "up" | "down",
  ): void => {
    useScopedShortcut(
      id,
      (event) => {
        if ((direction === "up" || direction === "down") && isInCodeMirrorEditor(event.target))
          return;
        event.preventDefault();
        navigatePane(featureId, direction);
      },
      "editor",
      { enabled: isEditorFocused },
    );
  };
  usePaneShortcut("editor-nav-pane-left", "left");
  usePaneShortcut("editor-nav-pane-right", "right");
  usePaneShortcut("editor-nav-pane-up", "up");
  usePaneShortcut("editor-nav-pane-down", "down");
}

const FeatureEditorTab = memo(
  forwardRef<FeatureEditorTabHandle, FeatureEditorTabProps>(function FeatureEditorTab(props, ref) {
    const layoutFeatureId = useFeatureLayoutContext()?.featureId ?? props.featureId;
    const editor = useEditorState(props.featureId);
    const target = useEditorBackend(props.featureId, props.projectId);
    useEffect(
      () => rememberFeatureProject(props.featureId, props.projectId),
      [props.featureId, props.projectId],
    );
    useEffect(() => {
      if (target.kind === "plugin") rememberEditorSurface(props.featureId, target.id);
    }, [props.featureId, target.kind, target.id]);
    const navigatePane = useEditorStore((state) => state.navigatePane);
    const layoutEditorFocused = useFeatureLayoutStore(
      (state) => getFocusedTab(selectFeatureLayout(layoutFeatureId)(state)) === "editor",
    );
    const visible = useFeatureLayoutStore((state) =>
      isTabVisible(selectFeatureLayout(layoutFeatureId)(state), "editor"),
    );
    const isEditorFocused = props.focusedOverride ?? layoutEditorFocused;
    const [fileSearchOpen, setFileSearchOpen] = useState(false);
    const { value: persistedCollapsed, setValue: persistCollapsed } = useSetting(
      EDITOR_SIDEBAR_COLLAPSED_SETTING,
    );
    useFileWatcher(props.projectId, props.featureId);
    const confirmedConflicts = useConfirmedConflictPaths(props.featureId);
    const focus = useEditorFocusState(
      props.featureId,
      editor.activePaneId,
      isEditorFocused,
      target,
    );
    const leave = useEditorLeaveGuard(ref, props.featureId, layoutFeatureId, editor.panes, focus);
    const handleToggleSidebar = useCallback(() => {
      // The file tree's visibility is this view's own state; the setting only
      // remembers it for the next editor that opens, so the toggle doesn't wait.
      editor.toggleSidebar();
      void persistCollapsed(String(editor.sidebarVisible));
    }, [editor.sidebarVisible, editor.toggleSidebar, persistCollapsed]);
    useEditorNavigationShortcuts({
      featureId: props.featureId,
      handleToggleSidebar,
      isEditorFocused,
      navigatePane,
    });
    const activeFilePath = editor.panes[editor.activePaneId]?.activeFilePath ?? null;
    useAddSelectionToPrompt({
      featureId: props.featureId,
      enabled: isEditorFocused && !!activeFilePath,
      getActive: () => {
        const view = focus.getActiveView();
        return view && activeFilePath ? { view, filePath: activeFilePath } : null;
      },
    });
    useFeatureEditorEffects({
      focus,
      initFeature: editor.initFeature,
      isEditorFocused,
      persistedCollapsed,
      sidebarVisible: editor.sidebarVisible,
      sidebarAutoHidden: editor.sidebarAutoHidden === true,
      toggleSidebar: editor.toggleSidebar,
    });
    const isWorktree = Boolean(useFeatureWorktreePath(props.featureId, props.projectId));
    return (
      <FeatureEditorView
        props={props}
        editor={editor}
        focus={focus}
        leave={leave}
        confirmedConflicts={confirmedConflicts}
        fileSearchOpen={fileSearchOpen}
        setFileSearchOpen={setFileSearchOpen}
        isWorktree={isWorktree}
        handleToggleSidebar={handleToggleSidebar}
        target={target}
        visible={visible}
      />
    );
  }),
);

/**
 * Where the open files are listed. The editor's only pane has them above the
 * tree and the code, full width; split, each pane lists its own. The tree's
 * toggle opens that row, except on a phone, which has a rail and a drawer, and
 * with an editor that lists its files itself (Neovim, a plugin).
 */
function useOpenFilesPlacement(
  splitTree: EditorSplitNode,
  target: EditorTarget,
): { aloneInPane: string | null; toggleInTabs: boolean } {
  const phone = useIsMobile();
  const lists = target.kind === "codemirror" || target.kind === "loading";
  const aloneInPane = !phone && lists && splitTree.type === "leaf" ? splitTree.id : null;
  return {
    aloneInPane,
    toggleInTabs: aloneInPane !== null || (!phone && target.kind === "codemirror"),
  };
}

/** The file tree, and its toggle when the row of open files holds it. */
function useEditorTree({
  featureId,
  projectId,
  isWorktree,
  toggleInTabs,
  visible,
  onToggle,
  setFileSearchOpen,
}: {
  featureId: number;
  projectId: number;
  isWorktree: boolean;
  toggleInTabs: boolean;
  visible: boolean;
  onToggle: () => void;
  setFileSearchOpen: (open: boolean) => void;
}): { sidebar: ReactElement; treeToggle: ReactElement | undefined } {
  const treeToggle = useMemo(
    () => (toggleInTabs ? <EditorTreeToggle visible={visible} onToggle={onToggle} /> : undefined),
    [onToggle, toggleInTabs, visible],
  );
  const sidebar = useMemo(
    () => (
      <div className="glass-surface flex h-full flex-col bg-sidebar">
        <EditorTreeHeader
          isWorktree={isWorktree}
          onToggle={toggleInTabs ? undefined : onToggle}
          onOpenFileSearch={() => setFileSearchOpen(true)}
        />
        <div className="flex-1 overflow-hidden">
          <FileTree projectId={projectId} featureId={featureId} />
        </div>
      </div>
    ),
    [featureId, isWorktree, onToggle, projectId, setFileSearchOpen, toggleInTabs],
  );
  return { sidebar, treeToggle };
}

function FeatureEditorView({
  props,
  editor,
  focus,
  leave,
  confirmedConflicts,
  fileSearchOpen,
  setFileSearchOpen,
  isWorktree,
  handleToggleSidebar,
  target,
  visible,
}: {
  props: FeatureEditorTabProps;
  editor: ReturnType<typeof useEditorState>;
  focus: EditorFocusState;
  leave: EditorLeaveGuard;
  confirmedConflicts: ReturnType<typeof useConfirmedConflictPaths>;
  fileSearchOpen: boolean;
  setFileSearchOpen: (open: boolean) => void;
  isWorktree: boolean;
  handleToggleSidebar: () => void;
  target: EditorTarget;
  visible: boolean;
}) {
  const { aloneInPane, toggleInTabs } = useOpenFilesPlacement(editor.splitTree, target);
  const { sidebar, treeToggle } = useEditorTree({
    featureId: props.featureId,
    projectId: props.projectId,
    isWorktree,
    toggleInTabs,
    visible: editor.sidebarVisible,
    onToggle: handleToggleSidebar,
    setFileSearchOpen,
  });
  const editorPane = useMemo(
    () => (
      <SelectedEditorSurface
        featureId={props.featureId}
        projectId={props.projectId}
        projectPath={props.projectPath}
        target={target}
        visible={visible}
      >
        <EditorSplitTree
          node={editor.splitTree}
          featureId={props.featureId}
          projectId={props.projectId}
          leading={aloneInPane ? undefined : treeToggle}
          hidesTabs={aloneInPane !== null}
          onEditorViewChange={focus.handleEditorViewChange}
        />
      </SelectedEditorSurface>
    ),
    [
      editor.splitTree,
      focus.handleEditorViewChange,
      props.featureId,
      props.projectId,
      props.projectPath,
      aloneInPane,
      target,
      treeToggle,
      visible,
    ],
  );
  return (
    <ConfirmedConflictPathsProvider conflicts={confirmedConflicts}>
      <div ref={focus.rootRef} className="flex h-full flex-col">
        <EditorLeaveDialog leave={leave} />
        {fileSearchOpen && (
          <FileSearchDialog
            projectId={props.projectId}
            featureId={props.featureId}
            open
            onOpenChange={setFileSearchOpen}
          />
        )}
        {aloneInPane && (
          <EditorSubTabs
            featureId={props.featureId}
            projectId={props.projectId}
            paneId={aloneInPane}
            leading={treeToggle}
          />
        )}
        <div className="min-h-0 flex-1">
          <EditorSidebarLayout
            toggleInTabs={toggleInTabs}
            sidebarVisible={editor.sidebarVisible}
            sidebar={sidebar}
            editor={editorPane}
            onToggleSidebar={handleToggleSidebar}
            activeFilePath={editor.panes[editor.activePaneId]?.activeFilePath ?? null}
          />
        </div>
      </div>
    </ConfirmedConflictPathsProvider>
  );
}

export default FeatureEditorTab;
