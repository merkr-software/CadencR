import { useWorkspaceHasGit } from "@/hooks/useProjectGit";
import type { UiTranslator } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compartment, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  useGetBlame,
  useGetFeatureWorkingDir,
  useReadFile,
  type ReadFileResponse,
} from "@/api/generated";
import { useSetting } from "@/hooks/useSetting";
import { useEditorLanguage } from "@/hooks/useEditorLanguage";
import { useQueryErrorToast } from "@/hooks/useQueryErrorToast";
import { useScopedShortcut } from "@/hooks/useShortcut";
import { setGitGutterBaseline } from "@/lib/editor/git-gutter/git-gutter-extension";
import { useGitGutter } from "@/lib/editor/git-gutter/useGitGutter";
import { getPreviewKind } from "@/lib/file-language";
import { useLsp } from "@/lib/lsp/useLsp";
import { useEditorStore } from "@/stores/editor-store";
import { scrollToEditorLine } from "./editor-lines";
import { registerSave } from "./editorSaveRegistry";
import { gitBlameExtension } from "./git-blame-extension";
import { getLanguageExtension } from "./language-extensions";
import { useEditorFormat } from "./useEditorFormat";
import { useEditorTabPosition } from "./useEditorTabPosition";
import { useEditorSave } from "./useEditorSave";
import { useLargeFileMode } from "./useLargeFileMode";

export interface CodeMirrorEditorProps {
  background?: boolean;
  filePath: string;
  projectId: number;
  paneId: string;
  featureId: number;
  searchOpen: boolean;
  searchReopenSignal: number;
  searchReplaceMode?: boolean;
  searchReplaceFocusSignal?: number;
  goToLineOpen?: boolean;
  goToLineReopenSignal?: number;
  onCloseSearch: () => void;
  onCloseGoToLine?: () => void;
  onEditorViewChange?: (paneId: string, view: EditorView | null) => void;
}

const AUTO_SAVE_DELAY_MS = 1500;

function blameUnavailable(t: UiTranslator): string {
  return t(
    "workspace.editor.useCodeMirrorEditorController.blameUnavailable",
    "Git blame unavailable",
  );
}

function deriveFileAccessState(fileData: ReadFileResponse | undefined, largeMode: boolean) {
  const fileOrigin = fileData?.origin ?? "workspace";
  const isRemapped = Boolean(fileData?.remapped);
  const fileReadOnly = Boolean(fileData?.readonly);
  const resolvedPath = fileData?.resolved_path || undefined;
  const isWorkspaceFile = fileData !== undefined && fileOrigin === "workspace" && !isRemapped;
  return {
    fileOrigin,
    isRemapped,
    fileReadOnly,
    resolvedPath,
    isWorkspaceFile,
    isReadOnly: largeMode || fileReadOnly,
  };
}

function useEditorGitAnnotations(
  props: CodeMirrorEditorProps,
  gitBlameSetting: string | null | undefined,
  workspaceActive: boolean,
) {
  const hasGit = useWorkspaceHasGit();
  const isBlameEnabled = hasGit && (gitBlameSetting ?? "false") === "true";
  const blame = useGetBlame(
    {
      project_id: props.projectId,
      feature_id: props.featureId,
      file_path: props.filePath,
    },
    {
      query: {
        enabled: workspaceActive && isBlameEnabled && Boolean(props.projectId && props.filePath),
        refetchOnWindowFocus: false,
      },
    },
  );
  useQueryErrorToast(
    { isError: workspaceActive && isBlameEnabled && blame.isError, error: blame.error },
    blameUnavailable,
    `git-blame:${props.featureId}:${props.filePath}`,
  );
  const gitGutter = useGitGutter({
    projectId: props.projectId,
    featureId: props.featureId,
    filePath: props.filePath,
    enabled: hasGit && workspaceActive,
  });
  return { blame, gitGutter, isBlameEnabled };
}

function useEditorFileData(props: CodeMirrorEditorProps) {
  const language = useEditorLanguage(props.projectId, props.filePath);
  const { value: vimModeLevelSetting } = useSetting("editor_vim_mode_level");
  const { value: autoSaveSetting } = useSetting("editor_auto_save");
  const { value: gitBlameSetting } = useSetting("editor_git_blame");
  const fileQuery = useReadFile(
    {
      project_id: props.projectId,
      feature_id: props.featureId,
      file_path: props.filePath,
    },
    {
      query: {
        enabled: Boolean(props.filePath && props.projectId),
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    },
  );
  const largeFile = useLargeFileMode({
    large: fileQuery.data?.large,
    content: fileQuery.data?.content,
  });
  const access = deriveFileAccessState(fileQuery.data, largeFile.largeMode);
  const workspaceActive = access.isWorkspaceFile && !largeFile.largeMode;
  const workingDir = useGetFeatureWorkingDir(
    props.featureId,
    { project_id: props.projectId },
    {
      query: {
        enabled: workspaceActive && Boolean(props.featureId && props.projectId),
        refetchOnWindowFocus: false,
      },
    },
  );
  const lsp = useLsp({
    workspaceRoot: workingDir.data?.path ?? undefined,
    filePath: props.filePath,
    projectId: props.projectId,
    featureId: props.featureId,
    paneId: props.paneId,
    editorLanguageId: language.languageId,
    explicitPlainText:
      language.languageId === "plaintext" &&
      (language.preference !== "auto" ||
        language.inheritedLanguageId !== language.detectedLanguageId),
    enabled: workspaceActive && !language.isLoading && !language.loadError,
  });
  const { blame, gitGutter, isBlameEnabled } = useEditorGitAnnotations(
    props,
    gitBlameSetting,
    workspaceActive,
  );
  const vimModeLevel = vimModeLevelSetting ?? "0";
  return {
    blame,
    fileOrigin: access.fileOrigin,
    fileQuery,
    fileReadOnly: access.fileReadOnly,
    gitGutter,
    isAutoSaveEnabled: (autoSaveSetting ?? "false") === "true",
    isBlameEnabled,
    isReadOnly: access.isReadOnly,
    isRemapped: access.isRemapped,
    // Level 1 keeps using @replit/codemirror-vim, unchanged from before this setting split.
    isVimEnabled: vimModeLevel === "1",
    isWorkspaceFile: access.isWorkspaceFile,
    language,
    largeFile,
    lsp,
    resolvedPath: access.resolvedPath,
    workspaceActive,
    workspaceRoot: workingDir.data?.path ?? undefined,
  };
}

type EditorFileData = ReturnType<typeof useEditorFileData>;

function useEditorExtensionSync(
  data: EditorFileData,
  editorView: EditorView | null,
  viewRef: React.RefObject<EditorView | null>,
  blameCompartment: React.RefObject<Compartment>,
  lspCompartment: React.RefObject<Compartment>,
) {
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const extension =
      data.isBlameEnabled && data.blame.data ? gitBlameExtension(data.blame.data.lines) : [];
    view.dispatch({ effects: blameCompartment.current.reconfigure(extension) });
  }, [blameCompartment, data.blame.data, data.fileQuery.data, data.isBlameEnabled, viewRef]);
  useEffect(() => {
    if (!editorView) return;
    editorView.dispatch({ effects: lspCompartment.current.reconfigure(data.lsp.extension) });
  }, [data.lsp.extension, editorView, lspCompartment]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setGitGutterBaseline.of(data.gitGutter.baseline) });
  }, [data.fileQuery.data, data.gitGutter.baseline, viewRef]);
}

interface BufferLifecycleInput {
  props: CodeMirrorEditorProps;
  data: EditorFileData;
  editorView: EditorView | null;
  viewRef: React.RefObject<EditorView | null>;
  autoSaveTimerRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
  save: ReturnType<typeof useEditorSave>["save"];
  clearPendingGoToLine: ReturnType<typeof useEditorStore.getState>["clearPendingGoToLine"];
  pendingGoToLine: number | undefined;
  pendingGoToColumn: number | undefined;
}

function useBufferLifecycle(input: BufferLifecycleInput) {
  const { props } = input;
  useEffect(() => {
    return registerSave(props, input.save);
  }, [input.save, props.featureId, props.filePath, props.paneId]);
  useEffect(
    () => () => {
      if (input.autoSaveTimerRef.current) clearTimeout(input.autoSaveTimerRef.current);
    },
    [input.autoSaveTimerRef],
  );
  useEffect(() => {
    if (!input.editorView || !input.data.fileQuery.data || input.pendingGoToLine == null) return;
    scrollToEditorLine(input.editorView, input.pendingGoToLine, input.pendingGoToColumn);
    input.clearPendingGoToLine(props.featureId, props.paneId, props.filePath);
  }, [
    input.clearPendingGoToLine,
    input.data.fileQuery.data,
    input.editorView,
    input.pendingGoToLine,
    input.pendingGoToColumn,
    props.featureId,
    props.filePath,
    props.paneId,
  ]);
}

function useEditorBuffer(props: CodeMirrorEditorProps, data: EditorFileData) {
  const viewRef = useRef<EditorView | null>(null);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSaveEnabledRef = useRef(data.isAutoSaveEnabled);
  autoSaveEnabledRef.current = data.isAutoSaveEnabled;
  const blameCompartment = useRef(new Compartment());
  const lspCompartment = useRef(new Compartment());
  const setCursorPosition = useEditorStore((state) => state.setCursorPosition);
  const clearPendingGoToLine = useEditorStore((state) => state.clearPendingGoToLine);
  const { cursorPosition, pendingGoToLine, pendingGoToColumn } = useEditorTabPosition(props);
  const { beforeWrite, isFormatting } = useEditorFormat({
    projectId: props.projectId,
    featureId: props.featureId,
    filePath: props.filePath,
    viewRef,
    largeMode: data.largeFile.largeMode,
    disabled: data.fileReadOnly || !data.isWorkspaceFile,
  });
  const saveState = useEditorSave({
    projectId: props.projectId,
    featureId: props.featureId,
    paneId: props.paneId,
    filePath: props.filePath,
    content: data.fileQuery.data?.content,
    revision: data.fileQuery.data?.revision,
    viewRef,
    beforeWrite,
  });
  const handleChange = useCallback(
    (doc: Text): void => {
      if (data.isReadOnly) return;
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      if (!saveState.onDocChange(doc) || !autoSaveEnabledRef.current) return;
      autoSaveTimerRef.current = setTimeout(() => void saveState.saveQuiet(), AUTO_SAVE_DELAY_MS);
    },
    [data.isReadOnly, saveState.onDocChange, saveState.saveQuiet],
  );
  const handleEditorViewChange = useCallback(
    (view: EditorView | null): void => {
      setEditorView(view);
      if (view) saveState.onDocChange(view.state.doc);
      props.onEditorViewChange?.(props.paneId, view);
    },
    [props, saveState.onDocChange],
  );
  const cursorExtension = useMemo(
    () =>
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet) return;
        const cursor = update.state.selection.main.head;
        const line = update.state.doc.lineAt(cursor);
        setCursorPosition(props.featureId, props.paneId, props.filePath, {
          line: line.number,
          col: cursor - line.from + 1,
        });
      }),
    [props.featureId, props.filePath, props.paneId, setCursorPosition],
  );
  useEditorExtensionSync(data, editorView, viewRef, blameCompartment, lspCompartment);
  useBufferLifecycle({
    props,
    data,
    editorView,
    viewRef,
    autoSaveTimerRef,
    save: saveState.saveForClose,
    clearPendingGoToLine,
    pendingGoToLine,
    pendingGoToColumn,
  });
  return {
    autoSavedVisible: saveState.autoSavedVisible,
    saveState,
    isFormatting,
    blameCompartment,
    cursorExtension,
    cursorPosition: cursorPosition ?? { line: 1, col: 1 },
    editorView,
    handleChange,
    handleEditorViewChange,
    handleSave: (): void => {
      // Permissions can change before the watcher refreshes. Let the service recheck a draft.
      if (data.largeFile.largeMode || (data.fileReadOnly && !saveState.isDirty())) return;
      void saveState.save();
    },
    lspCompartment,
    viewRef,
  };
}

type EditorBuffer = ReturnType<typeof useEditorBuffer>;

function useEditorPreview(
  props: CodeMirrorEditorProps,
  data: EditorFileData,
  buffer: EditorBuffer,
) {
  const [content, setContent] = useState<string | null>(null);
  const kind = getPreviewKind(props.filePath);
  // The table is virtualized and its parse is capped (100k rows × 200
  // columns) behind a loading state, so a CSV keeps its preview in large-file
  // mode — where a big export needs it most.
  const supported = kind !== null && (kind === "csv" || !data.largeFile.largeMode);
  const toggle = useCallback((): void => {
    if (!supported) return;
    setContent((previous) =>
      previous !== null ? null : (buffer.viewRef.current?.state.doc.toString() ?? ""),
    );
    props.onCloseSearch();
  }, [buffer.viewRef, props, supported]);
  useScopedShortcut(
    "editor-toggle-preview",
    (event) => {
      event.preventDefault();
      toggle();
    },
    "editor",
    { enabled: supported && !props.background },
  );
  return useMemo(
    () => ({
      content,
      isPreviewing: content !== null,
      kind,
      toggle: supported ? { active: content !== null, onToggle: toggle } : undefined,
    }),
    [content, kind, supported, toggle],
  );
}

export function useCodeMirrorEditorController(props: CodeMirrorEditorProps) {
  const data = useEditorFileData(props);
  const buffer = useEditorBuffer(props, data);
  const preview = useEditorPreview(props, data, buffer);
  const languageExtension = useMemo(
    () =>
      data.largeFile.largeMode
        ? null
        : getLanguageExtension(props.filePath, data.language.languageId),
    [data.language.languageId, data.largeFile.largeMode, props.filePath],
  );
  return {
    buffer,
    data,
    languageExtension,
    preview,
  };
}

export type CodeMirrorEditorController = ReturnType<typeof useCodeMirrorEditorController>;
