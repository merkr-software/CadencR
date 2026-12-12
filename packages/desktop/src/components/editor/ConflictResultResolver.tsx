import { useUiTranslation, translateUi, type UiTranslator } from "@/lib/i18n/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import type { EditorView } from "@codemirror/view";
import { EditorView as CodeMirrorView } from "@codemirror/view";
import { Compartment, type Extension, type Text } from "@codemirror/state";
import { Loader2Icon } from "lucide-react";
import type { GitOperationKind } from "@/api/generated";
import { useSetting } from "@/hooks/useSetting";
import { useEditorLanguage } from "@/hooks/useEditorLanguage";
import BaseCodeMirrorEditor from "./BaseCodeMirrorEditor";
import { EditorDiskSyncIndicator, type EditorDiskSyncState } from "./EditorDiskSyncIndicator";
import { getLanguageExtension } from "./language-extensions";
import { registerSave } from "./editorSaveRegistry";
import { useEditorFormat } from "./useEditorFormat";
import { useEditorSave } from "./useEditorSave";
import { conflictResolutionControls } from "./conflict-resolution-extension";
import {
  applyConflictChoice,
  buildConflictHunks,
  type ConflictChoice,
  type MappedConflictHunk,
} from "./conflict-resolution-adapter";
const AUTO_SAVE_DELAY_MS = 1500;

interface ConflictResultResolverProps {
  featureId: number;
  paneId: string;
  projectId: number;
  filePath: string;
  initialContent: string;
  operation: GitOperationKind | null;
  onEditorViewChange?: (paneId: string, view: EditorView | null) => void;
}

export default function ConflictResultResolver(props: ConflictResultResolverProps): ReactElement {
  const { t } = useUiTranslation();
  const editor = useConflictResultEditor(props);
  const labels = conflictSourceLabels(props.operation, t);
  const localizedControls = useRef(new Compartment());
  const controls = useMemo<Extension[]>(
    () => [
      conflictResolutionControls({
        hunks: editor.hunks,
        currentLabel: labels.current,
        incomingLabel: labels.incoming,
        onApply: editor.onApply,
        t,
      }),
      CodeMirrorView.contentAttributes.of({
        "aria-label": t("workspace.editor.conflictResult.writableResult", "Writable Result"),
      }),
    ],
    [editor.hunks, editor.onApply, labels.current, labels.incoming, t],
  );
  useEffect(() => {
    const view = editor.viewRef.current;
    const compartment = localizedControls.current;
    if (view && compartment.get(view.state) !== controls) {
      view.dispatch({ effects: compartment.reconfigure(controls) });
    }
  }, [controls, editor.viewRef]);
  // One writable Result view, edited like any file. The conflict regions and
  // per-hunk actions live inline in CodeMirror — no toolbar, header, or footer.
  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <div
        className="min-h-0 flex-1 overflow-hidden"
        aria-label={t("workspace.editor.conflictResult.writableResult", "Writable Result")}
      >
        <BaseCodeMirrorEditor
          initialContent={editor.diskSync.draft ?? props.initialContent}
          language={editor.languageExtension}
          vimMode={editor.vimEnabled}
          editorViewRef={editor.viewRef}
          onDocChange={editor.onChange}
          onSave={editor.onSave}
          onEditorViewChange={editor.onViewChange}
          extraExtensions={[localizedControls.current.of(controls), resultEditorTheme]}
          className="h-full overflow-hidden"
        />
      </div>
      <ConflictEditorStatus sync={editor.diskSync} isFormatting={editor.isFormatting} />
      <p className="sr-only" aria-live="polite">
        {editor.announcement}
      </p>
    </div>
  );
}

function ConflictEditorStatus({
  sync,
  isFormatting,
}: {
  sync: EditorDiskSyncState;
  isFormatting: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { isSaving, errorMessage } = sync;
  if (!isSaving && !isFormatting && !errorMessage && !sync.diskChanged) return null;
  return (
    <div className="absolute bottom-2 right-3 z-10 flex items-center gap-1.5 rounded border border-border bg-popover px-2 py-1 text-xs shadow-md">
      <EditorDiskSyncIndicator sync={sync} />
      {(isSaving || isFormatting) && <Loader2Icon className="size-3 animate-spin" aria-hidden />}
      {(errorMessage || isSaving || isFormatting) && (
        <span
          role={errorMessage ? "alert" : "status"}
          className={errorMessage ? "text-destructive" : "text-muted-foreground"}
        >
          {errorMessage ??
            (isFormatting
              ? t("workspace.editor.conflictResult.formatting", "Formatting…")
              : t("workspace.editor.conflictResult.saving", "Saving…"))}
        </span>
      )}
    </div>
  );
}

function useConflictResultEditor({
  featureId,
  paneId,
  projectId,
  filePath,
  initialContent,
  onEditorViewChange,
}: ConflictResultResolverProps) {
  const viewRef = useRef<EditorView | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mapping = useConflictHunkMappings({
    paneId,
    initialContent,
    viewRef,
    onEditorViewChange,
  });
  const language = useEditorLanguage(projectId, filePath);
  const { value: vimSetting } = useSetting("editor_vim_mode");
  const { value: autoSaveSetting } = useSetting("editor_auto_save");
  const { beforeWrite, isFormatting } = useEditorFormat({
    projectId,
    featureId,
    filePath,
    viewRef,
    largeMode: false,
  });
  const saveState = useEditorSave({
    projectId,
    featureId,
    paneId,
    filePath,
    content: initialContent,
    viewRef,
    beforeWrite,
  });
  const autoSaveEnabledRef = useRef((autoSaveSetting ?? "false") === "true");
  autoSaveEnabledRef.current = (autoSaveSetting ?? "false") === "true";

  const onChange = useCallback(
    (doc: Text): void => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      if (!saveState.onDocChange(doc) || !autoSaveEnabledRef.current) return;
      autoSaveTimerRef.current = setTimeout(() => void saveState.saveQuiet(), AUTO_SAVE_DELAY_MS);
    },
    [saveState.onDocChange, saveState.saveQuiet],
  );
  const onSave = useCallback((): void => {
    void saveState.save();
  }, [saveState.save]);
  const languageExtension = useMemo(
    () => getLanguageExtension(filePath, language.languageId),
    [filePath, language.languageId],
  );

  useConflictSaveRegistration(
    featureId,
    paneId,
    filePath,
    saveState.saveForClose,
    autoSaveTimerRef,
  );

  return useMemo(
    () => ({
      viewRef,
      hunks: mapping.hunks,
      onApply: mapping.onApply,
      onChange,
      onSave,
      onViewChange: mapping.onViewChange,
      announcement: mapping.announcement,
      diskSync: saveState,
      isFormatting,
      vimEnabled: (vimSetting ?? "false") === "true",
      languageExtension,
    }),
    [languageExtension, mapping, onChange, onSave, saveState, isFormatting, vimSetting],
  );
}

function useConflictSaveRegistration(
  featureId: number,
  paneId: string,
  filePath: string,
  save: () => Promise<void>,
  autoSaveTimerRef: RefObject<ReturnType<typeof setTimeout> | null>,
): void {
  useEffect(() => {
    return registerSave({ featureId, paneId, filePath }, save);
  }, [featureId, filePath, paneId, save]);
  useEffect(
    () => () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    },
    [autoSaveTimerRef],
  );
}

function useConflictHunkMappings({
  paneId,
  initialContent,
  viewRef,
  onEditorViewChange,
}: Pick<ConflictResultResolverProps, "paneId" | "initialContent" | "onEditorViewChange"> & {
  viewRef: RefObject<EditorView | null>;
}) {
  const hunks = useMemo(() => buildConflictHunks(initialContent), [initialContent]);
  const [announcement, setAnnouncement] = useState("");
  const onApply = useCallback(
    (hunk: MappedConflictHunk, choice: ConflictChoice): void => {
      const applied = viewRef.current ? applyConflictChoice(viewRef.current, hunk, choice) : false;
      setAnnouncement(
        applied
          ? conflictChoiceAnnouncement(choice)
          : translateUi(
              "workspace.editor.conflictResult.applyFailed",
              "The hunk changed and could not be applied safely.",
            ),
      );
    },
    [viewRef],
  );
  const onViewChange = useCallback(
    (view: EditorView | null): void => onEditorViewChange?.(paneId, view),
    [onEditorViewChange, paneId],
  );
  return useMemo(
    () => ({
      hunks,
      onApply,
      onViewChange,
      announcement,
    }),
    [announcement, hunks, onApply, onViewChange],
  );
}

function conflictChoiceAnnouncement(choice: ConflictChoice): string {
  switch (choice) {
    case "current":
      return translateUi(
        "workspace.editor.conflictResult.appliedCurrent",
        "Applied current to the selected conflict hunk.",
      );
    case "incoming":
      return translateUi(
        "workspace.editor.conflictResult.appliedIncoming",
        "Applied incoming to the selected conflict hunk.",
      );
    case "both":
      return translateUi(
        "workspace.editor.conflictResult.appliedBoth",
        "Applied both to the selected conflict hunk.",
      );
  }
}

function conflictSourceLabels(
  operation: GitOperationKind | null,
  t: UiTranslator,
): {
  current: string;
  incoming: string;
} {
  if (operation === "merge") {
    return {
      current: t("workspace.editor.conflictResult.currentBranch", "Current branch"),
      incoming: t("workspace.editor.conflictResult.incomingBranch", "Incoming branch"),
    };
  }
  if (operation === "rebase") {
    return {
      current: t("workspace.editor.conflictResult.rebasedResult", "Rebased result"),
      incoming: t("workspace.editor.conflictResult.replayedCommit", "Replayed commit"),
    };
  }
  return {
    current: t("workspace.editor.conflictResult.indexStage2", "Index stage 2"),
    incoming: t("workspace.editor.conflictResult.indexStage3", "Index stage 3"),
  };
}

const resultEditorTheme = CodeMirrorView.theme({
  "&": { height: "100%" },
  ".cm-scroller": { overflow: "auto" },
});
