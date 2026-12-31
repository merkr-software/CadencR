import { translateUi } from "@/lib/i18n/ui";
/**
 * Editor view for a never-saved "untitled" scratch buffer. Restores its
 * in-memory document, skips read/blame/LSP entirely (none of them have a
 * meaningful target before the buffer is saved), and routes CMD+S into
 * the native Save As dialog via `useSaveAsDialog`. After the file lands
 * on disk the parent unmounts this component and a real
 * `CodeMirrorEditor` keyed on the new path takes over.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { useEditorStore } from "@/stores/editor-store";
import { toastError } from "@/lib/api-errors";
import BaseCodeMirrorEditor from "./BaseCodeMirrorEditor";
import { EditorStatusBar } from "./EditorStatusBar";
import { registerSave, unsavedChangesError } from "./editorSaveRegistry";
import { useSaveAsDialog } from "./useSaveAsDialog";

interface UntitledCodeMirrorEditorProps {
  filePath: string; // `untitled://<uuid>`
  projectId: number;
  paneId: string;
  featureId: number;
  onEditorViewChange?: (paneId: string, view: EditorView | null) => void;
}

export default function UntitledCodeMirrorEditor({
  filePath,
  projectId,
  paneId,
  featureId,
  onEditorViewChange,
}: UntitledCodeMirrorEditorProps) {
  const viewRef = useRef<EditorView | null>(null);

  const tab = useEditorStore((s) =>
    s.features[featureId]?.panes[paneId]?.tabs.find((item) => item.filePath === filePath),
  );
  const buffer = tab?.buffer;
  const cursorPosition = tab?.cursorPosition ?? { line: 1, col: 1 };
  const suggestedName = tab?.fileName ?? "Untitled";
  const setCursorPosition = useEditorStore((s) => s.setCursorPosition);
  const { saveAs, isSaving } = useSaveAsDialog({ projectId, featureId, paneId });

  const pending = useRef<Promise<boolean> | null>(null);
  const save = useCallback((): Promise<boolean> => {
    if (pending.current) return pending.current;
    const view = viewRef.current;
    if (!view || !buffer) return Promise.reject(unsavedChangesError());
    const doc = view.state.doc;
    const isCurrent = () =>
      viewRef.current === view &&
      view.state.doc === doc &&
      useEditorStore
        .getState()
        .features[featureId]?.panes[paneId]?.tabs.some(
          (tab) => tab.filePath === filePath && tab.buffer === buffer,
        ) === true;
    const { changePendingWrites } = useEditorStore.getState();
    changePendingWrites(featureId, paneId, buffer, 1);
    pending.current = saveAs(filePath, suggestedName, doc.toString(), isCurrent).finally(() => {
      pending.current = null;
      changePendingWrites(featureId, paneId, buffer, -1);
    });
    return pending.current;
  }, [buffer, featureId, paneId, saveAs, filePath, suggestedName]);

  const handleSave = useCallback(() => {
    void save().catch((err: unknown) =>
      toastError(
        err,
        translateUi("workspace.editor.untitled.saveFailed", "Failed to save buffer"),
        { projectId, featureId },
      ),
    );
  }, [save, projectId, featureId]);

  const handleEditorViewChange = useCallback(
    (view: EditorView | null): void => {
      onEditorViewChange?.(paneId, view);
    },
    [onEditorViewChange, paneId],
  );

  // Track cursor for the status bar — same pattern as CodeMirrorEditor.
  const cursorExtension = useMemo(
    () =>
      EditorView.updateListener.of((update) => {
        if (update.selectionSet) {
          const cursor = update.state.selection.main.head;
          const line = update.state.doc.lineAt(cursor);
          setCursorPosition(featureId, paneId, filePath, {
            line: line.number,
            col: cursor - line.from + 1,
          });
        }
      }),
    [setCursorPosition, featureId, paneId, filePath],
  );

  // `extraExtensions` is read only at mount inside BaseCodeMirrorEditor,
  // but we still keep the array reference stable so a parent re-render
  // doesn't push a fresh prop into the memoized child tree.
  const extraExtensions = useMemo(() => [cursorExtension], [cursorExtension]);

  // Register the same key in the save registry so existing call sites
  // (Save All, save-and-close prompt in EditorSubTabs) work uniformly.
  useEffect(() => {
    return registerSave({ featureId, paneId, filePath }, save);
  }, [featureId, paneId, filePath, save]);

  return (
    <div className="h-full flex flex-col">
      <BaseCodeMirrorEditor
        initialContent={buffer?.doc ?? ""}
        onDocChange={(doc) => {
          if (buffer) buffer.doc = doc;
        }}
        onSave={handleSave}
        extraExtensions={extraExtensions}
        editorViewRef={viewRef}
        onEditorViewChange={handleEditorViewChange}
        className="flex-1 overflow-auto"
      />
      <EditorStatusBar
        line={cursorPosition.line}
        col={cursorPosition.col}
        language="Plain Text"
        autoSavedVisible={isSaving}
        lspStatus="unsupported"
        lspLanguageId={null}
      />
    </div>
  );
}
