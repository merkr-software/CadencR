import { translateUi } from "@/lib/i18n/ui";
import { lazy, memo, Suspense } from "react";
import { Loader2Icon } from "lucide-react";
import { apiErrorMessage } from "@/lib/api-errors";
import { cn } from "@/lib/utils";
import BaseCodeMirrorEditor from "./BaseCodeMirrorEditor";
import { editorBufferKeymap } from "./editor-buffer-keymap";
import { EditorExternalFileBanner } from "./EditorExternalFileBanner";
import { EditorFileErrorState } from "./EditorFileErrorState";
import { EditorGoToLinePanel } from "./EditorGoToLinePanel";
import { EditorLanguageSelector } from "./EditorLanguageSelector";
import { EditorStatusBar } from "./EditorStatusBar";
import EditorSearchPanel from "./editor-search/EditorSearchPanel";
import { bufferSearchExtension } from "./editor-search/search-extension";
import { LargeFileBanner } from "./LargeFileBanner";
import { useLspSuggestion } from "./lsp/useLspSuggestion";
import { EditorCommandsSlot } from "./lsp/EditorLspLayer";
import {
  useCodeMirrorEditorController,
  type CodeMirrorEditorController,
  type CodeMirrorEditorProps,
} from "./useCodeMirrorEditorController";

const EditorPreviewSurface = lazy(() =>
  import("./EditorPreviewSurface").then((module) => ({ default: module.EditorPreviewSurface })),
);
const BUFFER_KEYMAP_EXT = editorBufferKeymap();
const BUFFER_SEARCH_EXT = bufferSearchExtension();

function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  const controller = useCodeMirrorEditorController(props);
  useLspSuggestion(props.projectId, controller.data.lsp.resolution);
  // A restored draft stays editable even if the backing file has disappeared.
  const hasDocument = controller.data.fileQuery.data || controller.buffer.saveState.draft;
  if (controller.data.fileQuery.error && !hasDocument) {
    return (
      <EditorFileErrorState filePath={props.filePath} error={controller.data.fileQuery.error} />
    );
  }
  if (!hasDocument) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return <CodeMirrorEditorContent props={props} controller={controller} />;
}

function CodeMirrorEditorContent({
  props,
  controller,
}: {
  props: CodeMirrorEditorProps;
  controller: CodeMirrorEditorController;
}) {
  const { buffer, data, preview } = controller;
  const externalBannerPath =
    data.resolvedPath && (data.fileOrigin !== "workspace" || data.isRemapped || data.fileReadOnly)
      ? data.resolvedPath
      : undefined;
  return (
    <div className="h-full flex flex-col">
      {data.largeFile.largeMode && (
        <LargeFileBanner onEditAnyway={data.fileReadOnly ? undefined : data.largeFile.editAnyway} />
      )}
      {externalBannerPath && (
        <EditorExternalFileBanner
          origin={data.fileOrigin}
          resolvedPath={externalBannerPath}
          readonly={data.fileReadOnly}
          remapped={data.isRemapped}
        />
      )}
      <BaseCodeMirrorEditor
        initialContent={buffer.saveState.draft ?? data.fileQuery.data?.content ?? ""}
        language={controller.languageExtension}
        readOnly={data.isReadOnly}
        vimMode={data.isVimEnabled}
        ergonomics={!data.largeFile.largeMode}
        onDocChange={buffer.handleChange}
        onSave={buffer.handleSave}
        extraExtensions={[
          buffer.cursorExtension,
          buffer.blameCompartment.current.of([]),
          buffer.lspCompartment.current.of([]),
          // Keep the git-gutter StateField mounted even while `fileQuery` loads
          // for a restored dirty draft; `useGitGutter` gates the actual fetch.
          data.largeFile.largeMode ? [] : data.gitGutter.extension,
          BUFFER_SEARCH_EXT,
          BUFFER_KEYMAP_EXT,
        ]}
        editorViewRef={buffer.viewRef}
        onEditorViewChange={buffer.handleEditorViewChange}
        className={cn("flex-1 overflow-auto", preview.isPreviewing && "hidden")}
      />
      {!props.background && <EditorOverlays props={props} controller={controller} />}
      <EditorStatusBar
        line={buffer.cursorPosition.line}
        col={buffer.cursorPosition.col}
        language={<EditorLanguageSelector filePath={props.filePath} language={data.language} />}
        autoSavedVisible={buffer.autoSavedVisible}
        diskSync={buffer.saveState}
        isFormatting={buffer.isFormatting}
        readError={
          data.fileQuery.error
            ? apiErrorMessage(
                data.fileQuery.error,
                translateUi(
                  "workspace.editor.codeMirrorEditor.diskCheckFailed",
                  "Failed to check disk",
                ),
              )
            : undefined
        }
        lspStatus={data.lsp.status}
        lspLanguageId={data.lsp.languageId}
        lspError={data.lsp.errorMessage}
        onLspRetry={data.lsp.onRetry}
        preview={preview.toggle}
      />
    </div>
  );
}

function EditorOverlays({
  props,
  controller,
}: {
  props: CodeMirrorEditorProps;
  controller: CodeMirrorEditorController;
}) {
  const { buffer, data, preview } = controller;
  const view = buffer.editorView;
  // Keep workspace files relative so Markdown preview repo-root links and
  // image caches match workspace keys; pass canonical path for external/remapped files.
  const previewFilePath = data.isWorkspaceFile
    ? props.filePath
    : (data.resolvedPath ?? props.filePath);
  return (
    <>
      {preview.isPreviewing && preview.kind && (
        <Suspense fallback={null}>
          <EditorPreviewSurface
            kind={preview.kind}
            content={preview.content ?? ""}
            filePath={previewFilePath}
            projectId={props.projectId}
            featureId={props.featureId}
          />
        </Suspense>
      )}
      {view && (
        <EditorViewOverlays
          props={props}
          view={view}
          isPreviewing={preview.isPreviewing}
          workspaceActive={data.workspaceActive}
          workspaceRoot={data.workspaceRoot ?? null}
        />
      )}
    </>
  );
}

function EditorViewOverlays({
  props,
  view,
  isPreviewing,
  workspaceActive,
  workspaceRoot,
}: {
  props: CodeMirrorEditorProps;
  view: NonNullable<CodeMirrorEditorController["buffer"]["editorView"]>;
  isPreviewing: boolean;
  workspaceActive: boolean;
  workspaceRoot: string | null;
}) {
  return (
    <>
      {props.searchOpen && !isPreviewing && (
        <EditorSearchPanel
          view={view}
          featureId={props.featureId}
          paneId={props.paneId}
          reopenSignal={props.searchReopenSignal}
          replaceMode={props.searchReplaceMode ?? false}
          replaceFocusSignal={props.searchReplaceFocusSignal ?? 0}
          onClose={props.onCloseSearch}
        />
      )}
      {workspaceActive && (
        <EditorCommandsSlot
          view={view}
          projectId={props.projectId}
          featureId={props.featureId}
          workspaceRoot={workspaceRoot}
        />
      )}
      {props.goToLineOpen && !props.searchOpen && props.onCloseGoToLine && (
        <EditorGoToLinePanel
          view={view}
          reopenSignal={props.goToLineReopenSignal ?? 0}
          onClose={props.onCloseGoToLine}
        />
      )}
    </>
  );
}

export default memo(CodeMirrorEditor);
