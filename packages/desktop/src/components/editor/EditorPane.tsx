import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import type { EditorView } from "@codemirror/view";
import {
  lazy,
  memo,
  Suspense,
  useLayoutEffect,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { needsProtection } from "@/stores/editor-helpers";
import { useEditorStore, isUntitledPath } from "@/stores/editor-store";
import { useScopedGlobalShortcutById } from "@/hooks/useShortcut";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { KbdShortcut } from "@/components/KbdShortcut";
import { useShowsKeyboardHints } from "@/hooks/useShowsKeyboardHints";
import { isBinaryDocumentFile } from "@/lib/document-file";
import { isExcalidrawFile, isImageFile } from "@/lib/file-language";
import EditorSubTabs from "./EditorSubTabs";
import { copyFilePath } from "./copyFilePath";
import { clearPaneSearch } from "./editor-search/search-cache";
import { useActiveConflict } from "./useAutoConflictResolution";

const CodeMirrorEditor = lazy(() => import("./CodeMirrorEditor"));
const ConflictResolverEditor = lazy(() => import("./ConflictResolverEditor"));
const UntitledCodeMirrorEditor = lazy(() => import("./UntitledCodeMirrorEditor"));
const ImageFileViewer = lazy(() => import("./ImageFileViewer"));
const ExcalidrawEditor = lazy(() => import("./ExcalidrawEditor"));
// Binary documents have no text to edit: the editor shows the same read-only
// preview the Preview tab does.
const DocumentPreview = lazy(() =>
  import("@/components/document-preview/DocumentPreview").then((module) => ({
    default: module.DocumentPreview,
  })),
);

interface EditorPaneProps {
  featureId: number;
  paneId: string;
  projectId: number;
  isActive?: boolean;
  /** First in the row of open files: the file tree's toggle. */
  leading?: ReactNode;
  /** The open files are listed above, by `FeatureEditorTab`. */
  hidesTabs?: boolean;
  onEditorViewChange?: (paneId: string, view: EditorView | null) => void;
}

function useEditorFileShortcut({
  action,
  activeFilePath,
  id,
  isFocusedPane,
}: {
  action: () => void;
  activeFilePath: string | null;
  id: "editor-buffer-search" | "editor-replace" | "editor-go-to-line";
  isFocusedPane: boolean;
}): void {
  useScopedGlobalShortcutById(
    id,
    (event) => {
      if (!isFocusedPane || !activeFilePath) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    },
    "editor",
    { enabled: isFocusedPane && Boolean(activeFilePath) },
  );
}

function useEditorPaneShortcuts({
  activeFilePath,
  featureId,
  isFocusedPane,
  openGoToLine,
  openSearch,
  openUntitledBuffer,
  paneId,
}: {
  activeFilePath: string | null;
  featureId: number;
  isFocusedPane: boolean;
  openGoToLine: () => void;
  openSearch: (withReplace: boolean) => void;
  openUntitledBuffer: ReturnType<typeof useEditorStore.getState>["openUntitledBuffer"];
  paneId: string;
}): void {
  useEditorFileShortcut({
    action: () => openSearch(false),
    activeFilePath,
    id: "editor-buffer-search",
    isFocusedPane,
  });
  useEditorFileShortcut({
    action: () => openSearch(true),
    activeFilePath,
    id: "editor-replace",
    isFocusedPane,
  });
  useEditorFileShortcut({
    action: openGoToLine,
    activeFilePath,
    id: "editor-go-to-line",
    isFocusedPane,
  });
  useScopedGlobalShortcutById(
    "editor-new",
    (event) => {
      if (!isFocusedPane) return;
      event.preventDefault();
      event.stopPropagation();
      openUntitledBuffer(featureId, paneId);
    },
    "editor",
    { enabled: isFocusedPane },
  );
  useScopedGlobalShortcutById(
    "editor-copy-path",
    (event) => {
      if (!isFocusedPane) return;
      event.preventDefault();
      event.stopPropagation();
      copyFilePath(activeFilePath);
    },
    "editor",
    { enabled: isFocusedPane },
  );
}

function useEditorPaneControls({
  activeFilePath,
  featureId,
  isFocusedPane,
  openUntitledBuffer,
  paneId,
}: {
  activeFilePath: string | null;
  featureId: number;
  isFocusedPane: boolean;
  openUntitledBuffer: ReturnType<typeof useEditorStore.getState>["openUntitledBuffer"];
  paneId: string;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchReopenSignal, setSearchReopenSignal] = useState(0);
  const [replaceMode, setReplaceMode] = useState(false);
  const [replaceFocusSignal, setReplaceFocusSignal] = useState(0);
  const [goToLineOpen, setGoToLineOpen] = useState(false);
  const [goToLineReopenSignal, setGoToLineReopenSignal] = useState(0);
  const openSearch = useCallback((withReplace: boolean): void => {
    setSearchOpen((wasOpen) => {
      if (wasOpen) setSearchReopenSignal((value) => value + 1);
      return true;
    });
    if (withReplace) {
      setReplaceMode(true);
      setReplaceFocusSignal((value) => value + 1);
    }
  }, []);
  const closeSearch = useCallback((): void => {
    setSearchOpen(false);
    setReplaceMode(false);
  }, []);
  const openGoToLine = useCallback((): void => {
    setGoToLineOpen((wasOpen) => {
      if (wasOpen) setGoToLineReopenSignal((value) => value + 1);
      return true;
    });
  }, []);
  const closeGoToLine = useCallback((): void => setGoToLineOpen(false), []);
  useEditorPaneShortcuts({
    activeFilePath,
    featureId,
    isFocusedPane,
    openGoToLine,
    openSearch,
    openUntitledBuffer,
    paneId,
  });
  useEffect(() => () => clearPaneSearch(featureId, paneId), [featureId, paneId]);
  return useMemo(
    () => ({
      closeGoToLine,
      closeSearch,
      goToLineOpen,
      goToLineReopenSignal,
      replaceFocusSignal,
      replaceMode,
      searchOpen,
      searchReopenSignal,
    }),
    [
      closeGoToLine,
      closeSearch,
      goToLineOpen,
      goToLineReopenSignal,
      replaceFocusSignal,
      replaceMode,
      searchOpen,
      searchReopenSignal,
    ],
  );
}

export default function EditorPane({
  featureId,
  paneId,
  projectId,
  isActive,
  leading,
  hidesTabs = false,
  onEditorViewChange,
}: EditorPaneProps) {
  const activeFilePath = useEditorStore(
    (s) => s.features[featureId]?.panes[paneId]?.activeFilePath ?? null,
  );
  const activePaneId = useEditorStore((s) => s.features[featureId]?.activePaneId);
  const backgroundPaths = useEditorStore(
    useShallow(
      (s) =>
        s.features[featureId]?.panes[paneId]?.tabs
          .filter((tab) => tab.filePath !== activeFilePath && needsProtection(tab))
          .map((tab) => tab.filePath) ?? [],
    ),
  );
  const setActivePane = useEditorStore((s) => s.setActivePane);
  const openUntitledBuffer = useEditorStore((s) => s.openUntitledBuffer);
  const isFocusedPane = activePaneId === paneId;
  const controls = useEditorPaneControls({
    activeFilePath,
    featureId,
    isFocusedPane,
    openUntitledBuffer,
    paneId,
  });
  return (
    <div
      className="flex flex-col h-full"
      onFocus={() => {
        if (!isActive) setActivePane(featureId, paneId);
      }}
    >
      {!hidesTabs && (
        <EditorSubTabs
          featureId={featureId}
          paneId={paneId}
          projectId={projectId}
          leading={leading}
        />
      )}
      <div className="flex-1 overflow-hidden">
        {!activeFilePath && <EditorEmptyState />}
        {activeFilePath &&
          [activeFilePath, ...backgroundPaths].map((path) => (
            <EditorPaneContent
              key={JSON.stringify([featureId, paneId, path])}
              background={path !== activeFilePath}
              activeFilePath={path}
              controls={controls}
              featureId={featureId}
              onEditorViewChange={onEditorViewChange}
              paneId={paneId}
              projectId={projectId}
            />
          ))}
      </div>
    </div>
  );
}

const suspenseFallback = (
  <div className="flex flex-col gap-2 p-4 animate-pulse">
    <div className="h-4 w-3/4 rounded bg-muted" />
    <div className="h-4 w-1/2 rounded bg-muted" />
    <div className="h-4 w-5/6 rounded bg-muted" />
  </div>
);

const EditorPaneContent = memo(function EditorPaneContent({
  background,
  activeFilePath,
  controls,
  featureId,
  onEditorViewChange: publishView,
  paneId,
  projectId,
}: {
  background: boolean;
  activeFilePath: string;
  controls: ReturnType<typeof useEditorPaneControls>;
  featureId: number;
  onEditorViewChange: EditorPaneProps["onEditorViewChange"];
  paneId: string;
  projectId: number;
}) {
  const dirty = useEditorStore(
    (s) =>
      s.features[featureId]?.panes[paneId]?.tabs.find((tab) => tab.filePath === activeFilePath)
        ?.isDirty ?? false,
  );
  const activeConflict = useActiveConflict(activeFilePath, dirty);
  const [view, setView] = useState<EditorView | null>(null);
  const onEditorViewChange = useCallback((_: string, next: EditorView | null) => setView(next), []);
  useLayoutEffect(() => {
    if (background || !view) return;
    publishView?.(paneId, view);
    return () => publishView?.(paneId, null);
  }, [background, paneId, publishView, view]);
  return (
    <div hidden={background} className="h-full">
      <Suspense fallback={suspenseFallback}>
        {activeConflict ? (
          <ConflictResolverEditor
            filePath={activeFilePath}
            gitFilePath={activeConflict.gitPath}
            conflictKind={activeConflict.kind}
            projectId={projectId}
            paneId={paneId}
            featureId={featureId}
            onEditorViewChange={onEditorViewChange}
          />
        ) : isExcalidrawFile(activeFilePath) ? (
          <ExcalidrawEditor
            filePath={activeFilePath}
            projectId={projectId}
            featureId={featureId}
            paneId={paneId}
          />
        ) : isImageFile(activeFilePath) ? (
          <ImageFileViewer filePath={activeFilePath} projectId={projectId} featureId={featureId} />
        ) : isBinaryDocumentFile(activeFilePath) ? (
          <DocumentPreview filePath={activeFilePath} projectId={projectId} featureId={featureId} />
        ) : isUntitledPath(activeFilePath) ? (
          <UntitledCodeMirrorEditor
            filePath={activeFilePath}
            projectId={projectId}
            paneId={paneId}
            featureId={featureId}
            onEditorViewChange={onEditorViewChange}
          />
        ) : (
          <CodeMirrorEditor
            background={background}
            filePath={activeFilePath}
            projectId={projectId}
            paneId={paneId}
            featureId={featureId}
            searchOpen={controls.searchOpen}
            searchReopenSignal={controls.searchReopenSignal}
            searchReplaceMode={controls.replaceMode}
            searchReplaceFocusSignal={controls.replaceFocusSignal}
            goToLineOpen={controls.goToLineOpen}
            goToLineReopenSignal={controls.goToLineReopenSignal}
            onCloseSearch={controls.closeSearch}
            onCloseGoToLine={controls.closeGoToLine}
            onEditorViewChange={onEditorViewChange}
          />
        )}
      </Suspense>
    </div>
  );
});

/**
 * Empty pane hint; the keys follow the user's rebinds of the editor shortcuts.
 * A touch pointer has no keys to press: the key clause goes.
 */
function EditorEmptyState() {
  const { t } = useUiTranslation();
  const showsKeys = useShowsKeyboardHints();
  const newBufferKeys = useShortcutKeys("editor-new");
  const fuzzyKeys = useShortcutKeys("editor-fuzzy");
  return (
    <div className="flex items-center justify-center h-full px-4 text-muted-foreground text-sm text-center text-balance">
      <p className="leading-7">
        {showsKeys ? (
          <UiTrans
            i18nKey="workspace.editor.editorPane.emptyPane"
            defaults="Open a file from the sidebar, press <newBuffer /> for a new buffer, or use <fuzzy />"
            components={{
              newBuffer: <KbdShortcut keys={newBufferKeys} variant="hint" />,
              fuzzy: <KbdShortcut keys={fuzzyKeys} variant="hint" />,
            }}
          />
        ) : (
          t("workspace.editor.editorPane.emptyPaneTouch", "Open a file from the sidebar")
        )}
      </p>
    </div>
  );
}
