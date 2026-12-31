import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { translateUi } from "@/lib/i18n/ui";
import { needsProtection } from "@/stores/editor-helpers";
import { useEditorStore } from "@/stores/editor-store";
import type { EditorTab } from "@/stores/editor-store-types";
import { editorErrorMessage } from "./editor-error-message";
import { saveFile, unsavedChangesError } from "./editorSaveRegistry";

interface CloseBatch {
  targets: EditorTab[];
  discarded: Map<EditorTab["buffer"], EditorTab["buffer"]["doc"]>;
  current: EditorTab;
}

export function useEditorClose(featureId: number, paneId: string) {
  const [batch, setBatch] = useState<CloseBatch | null>(null);
  const [isSaving, setSaving] = useState(false);
  const busy = useRef(false);
  const currentTabs = useCallback(
    () => useEditorStore.getState().features[featureId]?.panes[paneId]?.tabs ?? [],
    [featureId, paneId],
  );

  // Keep the entire batch open until every modified document is accounted for.
  // Match by buffer identity: Save As can change the path or merge into an
  // existing tab, and a reopened file must not inherit a prior close request.
  const advance = useCallback(
    (targets: EditorTab[], discarded: CloseBatch["discarded"]) => {
      const live = new Map(currentTabs().map((tab) => [tab.buffer, tab]));
      const remaining = targets.flatMap(({ buffer }) => live.get(buffer) ?? []);
      const current = remaining.find(
        (tab) =>
          needsProtection(tab) &&
          (!discarded.has(tab.buffer) ||
            discarded.get(tab.buffer) !== tab.buffer.doc ||
            tab.pendingWrites),
      );
      if (current) {
        setBatch({ targets, discarded, current });
        return;
      }
      setBatch(null);
      const { closeTab } = useEditorStore.getState();
      if (remaining.length)
        closeTab(
          featureId,
          paneId,
          remaining.map((tab) => tab.filePath),
        );
    },
    [currentTabs, featureId, paneId],
  );

  const closeMany = useCallback(
    (filter: (path: string, index: number) => boolean) => {
      if (!batch && !busy.current)
        advance(
          currentTabs().filter((tab, index) => filter(tab.filePath, index)),
          new Map(),
        );
    },
    [batch, currentTabs, advance],
  );
  const requestClose = useCallback(
    (path: string) => closeMany((candidate) => candidate === path),
    [closeMany],
  );
  const cancel = useCallback(() => {
    if (!busy.current) setBatch(null);
  }, []);
  const handleDiscard = useCallback(() => {
    if (!batch || busy.current) return;
    const { buffer } = batch.current;
    advance(batch.targets, new Map(batch.discarded).set(buffer, buffer.doc));
  }, [advance, batch]);

  const handleSaveAndClose = useCallback(async () => {
    if (!batch || busy.current) return;
    const { filePath, buffer } = batch.current;
    busy.current = true;
    setSaving(true);
    try {
      const current = currentTabs().find((tab) => tab.buffer === buffer);
      if (current && needsProtection(current)) {
        if (current.filePath !== filePath) throw unsavedChangesError();
        if (!(await saveFile({ featureId, paneId, filePath }))) return;
        const saved = currentTabs().find((tab) => tab.buffer === buffer);
        if (saved && needsProtection(saved)) throw unsavedChangesError();
      }
      advance(batch.targets, batch.discarded);
    } catch (error) {
      toast.error(
        editorErrorMessage(
          error,
          translateUi("workspace.editor.editorSubTabs.saveFailed", "Failed to save file"),
        ),
        { scope: { featureId } },
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }, [advance, batch, currentTabs, featureId, paneId]);

  return useMemo(
    () => ({
      pendingClose: batch?.current ?? null,
      isSaving,
      closeMany,
      requestClose,
      cancel,
      handleDiscard,
      handleSaveAndClose,
    }),
    [batch, isSaving, closeMany, requestClose, cancel, handleDiscard, handleSaveAndClose],
  );
}
