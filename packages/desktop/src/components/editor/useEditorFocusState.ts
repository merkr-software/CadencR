import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { EditorView } from "@codemirror/view";
import { toast } from "@/lib/toast";
import { apiErrorMessage } from "@/lib/api-errors";
import { editorNavigation } from "@/lib/editors/editor-runtime";
import { focusKeptAfterClose } from "@/components/view-tabs/focus-after-close";
import { registerCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import type { EditorTarget } from "@/lib/editors/editor-registry";

export function useEditorFocusState(
  featureId: number,
  activePaneId: string,
  isEditorFocused: boolean,
  target: EditorTarget,
) {
  const activity = useWorkspaceActivity();
  const rootRef = useRef<HTMLDivElement>(null);
  const editorViewsRef = useRef<Map<string, EditorView>>(new Map());
  const mounted = useRef(false);
  const latest = useRef({ target, isEditorFocused, activePaneId });
  latest.current = { target, isEditorFocused, activePaneId };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const focusActiveEditor = useCallback((): void => {
    if (!activity.isActive()) return;
    if (editorNavigation.isOpening(featureId) && target.kind !== "codemirror") return;
    const editor = editorViewsRef.current.get(activePaneId);
    if (editor && target.kind === "codemirror") editor.focus();
    else
      void editorNavigation
        .focus(
          featureId,
          target,
          () =>
            mounted.current &&
            latest.current.isEditorFocused &&
            latest.current.target.id === target.id &&
            latest.current.target.kind === target.kind,
        )
        .catch((error: unknown) =>
          toast.error(apiErrorMessage(error, "The editor could not be focused")),
        );
  }, [activity, activePaneId, featureId, target]);
  useEffect(
    () =>
      registerCodeMirrorFocus(featureId, () => editorViewsRef.current.get(activePaneId)?.focus()),
    [activePaneId, featureId],
  );
  const shouldRestoreEditorFocus = useCallback((): boolean => {
    if (focusKeptAfterClose()) return false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest("[data-editor-file-tab]")) return true;
    return !(active instanceof HTMLElement && rootRef.current?.contains(active));
  }, []);
  const handleEditorViewChange = useCallback(
    (paneId: string, view: EditorView | null): void => {
      if (!view) {
        editorViewsRef.current.delete(paneId);
        return;
      }
      editorViewsRef.current.set(paneId, view);
      if (isEditorFocused && paneId === activePaneId && shouldRestoreEditorFocus()) {
        requestAnimationFrame(() => {
          if (
            activity.isActive() &&
            latest.current.isEditorFocused &&
            latest.current.activePaneId === paneId &&
            editorViewsRef.current.get(paneId) === view &&
            shouldRestoreEditorFocus()
          )
            view.focus();
        });
      }
    },
    [activity, activePaneId, isEditorFocused, shouldRestoreEditorFocus],
  );
  const getActiveView = useCallback(
    () => editorViewsRef.current.get(activePaneId) ?? null,
    [activePaneId],
  );
  return useMemo(
    () => ({
      focusActiveEditor,
      getActiveView,
      handleEditorViewChange,
      rootRef,
      shouldRestoreEditorFocus,
    }),
    [focusActiveEditor, getActiveView, handleEditorViewChange, shouldRestoreEditorFocus],
  );
}
