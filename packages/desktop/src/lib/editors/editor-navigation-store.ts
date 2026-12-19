import { create } from "zustand";
import type { EditorOpenFileParams } from "@cadencr/tab-sdk/protocol";
import { translateUi } from "@/lib/i18n/ui";
import type { EditorTarget } from "./editor-registry";

interface OpenedEditorFile {
  backendId: string;
  params: EditorOpenFileParams;
}
interface EditorFallback {
  backendId: string;
  reason: string;
}
interface EditorNavigationState {
  engaged: Readonly<Record<number, string>>;
  opened: Readonly<Record<number, OpenedEditorFile>>;
  fallbacks: Readonly<Record<number, EditorFallback>>;
  /**
   * Temporary CodeMirror override used when the selected plugin editor is
   * workspace-confined and the user opens a file outside the worktree. Unlike
   * `fallbacks`, this does not indicate a plugin failure and clears on the
   * next workspace file open (once CodeMirror has no unsaved edits).
   */
  builtinOverrides: Readonly<Record<number, EditorFallback>>;
}

/** UI state only; file paths change after the selected backend acknowledges. */
export const useEditorNavigationStore = create<EditorNavigationState>(() => ({
  engaged: {},
  opened: {},
  fallbacks: {},
  builtinOverrides: {},
}));

/** Keep rendering and file opens on CodeMirror while it holds unsaved work. */
export function resolveEditorNavigationTarget(
  target: EditorTarget,
  fallback: EditorFallback | undefined,
  hasUnsavedWork: boolean,
  builtinOverride?: EditorFallback,
): EditorTarget {
  if (fallback?.backendId === target.id)
    return { kind: "codemirror", id: target.id, reason: fallback.reason };
  if (target.kind === "plugin" && builtinOverride?.backendId === target.id)
    return { kind: "codemirror", id: target.id, reason: builtinOverride.reason };
  if (target.kind === "codemirror" || !hasUnsavedWork) return target;
  return {
    kind: "codemirror",
    id: target.id,
    reason: translateUi(
      "workspace.editor.openEditorFile.unsavedFallback",
      "Save or close your unsaved files before switching editors.",
    ),
  };
}

export function rememberEditorSurface(featureId: number, backendId: string): void {
  if (useEditorNavigationStore.getState().engaged[featureId] === backendId) return;
  useEditorNavigationStore.setState((state) => ({
    engaged: { ...state.engaged, [featureId]: backendId },
  }));
}

export function rememberEditorFile(
  featureId: number,
  backendId: string,
  params: EditorOpenFileParams,
): void {
  useEditorNavigationStore.setState((state) => ({
    opened: { ...state.opened, [featureId]: { backendId, params } },
  }));
}

export function setEditorFallback(featureId: number, backendId: string, reason: string): void {
  useEditorNavigationStore.setState((state) => ({
    fallbacks: { ...state.fallbacks, [featureId]: { backendId, reason } },
  }));
}

export function clearEditorFallback(featureId: number): void {
  useEditorNavigationStore.setState((state) => {
    const fallbacks = { ...state.fallbacks };
    delete fallbacks[featureId];
    return { fallbacks };
  });
}

export function setBuiltinEditorOverride(
  featureId: number,
  backendId: string,
  reason: string,
): void {
  useEditorNavigationStore.setState((state) => ({
    builtinOverrides: { ...state.builtinOverrides, [featureId]: { backendId, reason } },
  }));
}

export function clearBuiltinEditorOverride(featureId: number): void {
  useEditorNavigationStore.setState((state) => {
    if (!(featureId in state.builtinOverrides)) return state;
    const builtinOverrides = { ...state.builtinOverrides };
    delete builtinOverrides[featureId];
    return { builtinOverrides };
  });
}
