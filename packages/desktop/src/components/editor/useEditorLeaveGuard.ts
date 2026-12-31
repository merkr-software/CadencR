import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { translateUi } from "@/lib/i18n/ui";
import { useEditorStore } from "@/stores/editor-store";
import type { EditorFeatureState } from "@/stores/editor-store-types";
import type { FeatureEditorTabHandle } from "./FeatureEditorTab";
import { needsProtection } from "@/stores/editor-helpers";
import { registerEditorLeave } from "./editor-leave";
import { saveAll, unsavedChangesError } from "./editorSaveRegistry";
import { toast } from "@/lib/toast";
import { editorErrorMessage } from "./editor-error-message";

export function useEditorLeaveGuard(
  ref: React.ForwardedRef<FeatureEditorTabHandle>,
  featureId: number,
  layoutId: number,
  panes: EditorFeatureState["panes"],
  focus: Pick<FeatureEditorTabHandle, "focusActiveEditor">,
) {
  const [pendingProceed, setPendingProceed] = useState<(() => void) | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const busy = useRef(false);
  const getDirtyTabs = useCallback(
    () =>
      Object.entries(useEditorStore.getState().features[featureId]?.panes ?? {}).flatMap(
        ([paneId, pane]) =>
          pane.tabs
            .filter(needsProtection)
            .map(({ filePath }) => ({ featureId, paneId, filePath })),
      ),
    [featureId],
  );
  const requestLeave = useCallback(
    (proceed: () => void) => {
      if (busy.current) return;
      if (getDirtyTabs().length === 0) proceed();
      else setPendingProceed(() => proceed);
    },
    [getDirtyTabs],
  );
  useEffect(() => registerEditorLeave(layoutId, requestLeave), [layoutId, requestLeave]);
  useImperativeHandle(ref, () => ({ requestLeave, focusActiveEditor: focus.focusActiveEditor }), [
    requestLeave,
    focus.focusActiveEditor,
  ]);
  const cancel = useCallback(() => {
    if (!busy.current) setPendingProceed(null);
  }, []);
  const switchWithoutSaving = useCallback(() => {
    if (busy.current) return;
    setPendingProceed(null);
    pendingProceed?.();
  }, [pendingProceed]);
  const saveAndSwitch = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setIsSaving(true);
    try {
      if (!(await saveAll(getDirtyTabs()))) return;
      if (getDirtyTabs().length) throw unsavedChangesError();
      setPendingProceed(null);
      pendingProceed?.();
    } catch (error) {
      toast.error(
        editorErrorMessage(
          error,
          translateUi("workspace.editor.sidebar.saveFailed", "Failed to save files"),
        ),
        { scope: { featureId } },
      );
    } finally {
      busy.current = false;
      setIsSaving(false);
    }
  }, [getDirtyTabs, pendingProceed, featureId]);
  return useMemo(
    () => ({
      cancel,
      dirtyCount: pendingProceed
        ? Object.values(panes).flatMap((pane) => pane.tabs.filter(needsProtection)).length
        : 0,
      isSaving,
      open: pendingProceed !== null,
      saveAndSwitch,
      switchWithoutSaving,
    }),
    [cancel, panes, isSaving, pendingProceed, saveAndSwitch, switchWithoutSaving],
  );
}
