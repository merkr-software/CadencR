import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveEditorPath } from "@/api/generated";
import type { NonAgentTabReadiness } from "@/components/useAgentFirstNonAgentWork";
import {
  claudeProfileForPrompt,
  useSessionControls,
  useSessionFeatureData,
  useSessionRefs,
} from "@/components/WebSocketSessionFeatureBlockHooks";
import { useSessionTabs } from "@/components/WebSocketSessionFeatureBlockTabs";
import { requestAutoReveal } from "@/lib/auto-layout/auto-layout-controller";
import { isBinaryDocumentFile, isDocumentFile } from "@/lib/document-file";
import { openDocumentPreview } from "@/lib/open-document-preview";
import { isAbsolutePath, relativeToProject } from "@/lib/relative-path";
import { activateBuiltinFeatureTab, showBuiltinTab } from "@/lib/plugin-tabs/builtin-fallback";
import { ROOT_LEAF_ID, type TabKind } from "@/stores/feature-layout-schema";
import {
  activateFeatureTab,
  findPaneContaining,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { useEditorStore } from "@/stores/editor-store";
import { useOpenEditorFile } from "@/hooks/useOpenEditorFile";
import { useEditorBackend } from "@/hooks/useEditorBackend";
import type { OpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";

interface DiffFileOpeners {
  /** Git tab and other surfaces: switch to the Editor where it lives. */
  openInPlace: OpenDiffInEditor;
  /**
   * File references clicked in the agent conversation: with auto layout on,
   * the Editor splits in beside the agent instead of replacing it.
   */
  openBesideAgent: OpenDiffInEditor;
}

/** A clicked file reference normalized against the feature's editor root. */
function toProjectPath(filePath: string, rootPath: string): string {
  if (rootPath) {
    const relative = relativeToProject(filePath, rootPath);
    if (relative !== null) return relative || ".";
  }
  return filePath.replace(/^\.\//, "");
}

interface ResolvedNavigationTarget {
  path: string;
  /** True when the file lives outside the feature's active worktree/workspace. */
  outsideWorkspace: boolean;
}

function isUnresolvedExternalPath(filePath: string): boolean {
  return isAbsolutePath(filePath) || filePath.startsWith("~/");
}

/**
 * Resolve a clicked file link once with read-time fallbacks enabled so tabs
 * open directly on the canonical path when remapped (e.g. main repository)
 * instead of relying on read-time fallback during later tab refetches. Also
 * carries `outsideWorkspace` so workspace-confined plugin editors are bypassed
 * cleanly without tripping a permanent fallback.
 */
async function resolveNavigationTarget(
  projectId: number,
  featureId: number,
  normalizedPath: string,
  rootPath: string,
): Promise<ResolvedNavigationTarget> {
  try {
    const resolved = await resolveEditorPath({
      project_id: projectId,
      feature_id: featureId,
      file_path: normalizedPath,
      allow_fallback: true,
    });
    const outsideWorkspace = resolved.origin !== "workspace";
    if (!resolved.remapped) return { path: normalizedPath, outsideWorkspace };
    if (!outsideWorkspace) {
      return { path: toProjectPath(resolved.resolved_path, rootPath), outsideWorkspace: false };
    }
    return { path: resolved.resolved_path, outsideWorkspace: true };
  } catch {
    return { path: normalizedPath, outsideWorkspace: isUnresolvedExternalPath(normalizedPath) };
  }
}

export function useOpenDiffFileInEditor({
  projectId,
  featureId,
  layoutFeatureId,
  rootPath,
}: {
  projectId?: number;
  featureId: number;
  layoutFeatureId: number;
  rootPath: string;
  refs: ReturnType<typeof useSessionRefs>;
}): DiffFileOpeners {
  const openFile = useOpenEditorFile(featureId);
  const target = useEditorBackend(featureId);
  const requestIdRef = useRef(0);

  useEffect(
    () => () => {
      requestIdRef.current += 1;
    },
    [],
  );

  const openResolved = useCallback(
    (
      resolved: ResolvedNavigationTarget,
      lineNumber: number | undefined,
      column: number | undefined,
      reveal: () => void,
      preferDocumentPreview: boolean,
    ): void => {
      // Documents clicked in the conversation go to the Preview tab, which
      // auto layout splits in beside the agent like it does the Editor.
      // External editors also send binary documents to Preview.
      if (
        (preferDocumentPreview && isDocumentFile(resolved.path)) ||
        (target.kind !== "codemirror" && isBinaryDocumentFile(resolved.path))
      ) {
        openDocumentPreview({
          featureId,
          layoutFeatureId,
          filePath: resolved.path,
          source: "user-link",
        });
        return;
      }
      if (resolved.outsideWorkspace) {
        openFile(resolved.path, lineNumber, column, reveal, { outsideWorkspace: true });
      } else {
        openFile(resolved.path, lineNumber, column, reveal);
      }
    },
    [featureId, layoutFeatureId, openFile, target.kind],
  );

  const navigate = useCallback(
    (
      filePath: string,
      lineNumber: number | undefined,
      column: number | undefined,
      reveal: () => void,
      preferDocumentPreview: boolean,
    ): void => {
      const normalizedPath = toProjectPath(filePath, rootPath);
      const requestId = ++requestIdRef.current;
      if (projectId == null) {
        openResolved(
          { path: normalizedPath, outsideWorkspace: isUnresolvedExternalPath(normalizedPath) },
          lineNumber,
          column,
          reveal,
          preferDocumentPreview,
        );
        return;
      }
      void resolveNavigationTarget(projectId, featureId, normalizedPath, rootPath).then(
        (resolved) => {
          if (requestIdRef.current !== requestId) return;
          openResolved(resolved, lineNumber, column, reveal, preferDocumentPreview);
        },
      );
    },
    [featureId, openResolved, projectId, rootPath],
  );

  return useMemo(
    () => ({
      openInPlace: (filePath, lineNumber, column) =>
        navigate(
          filePath,
          lineNumber,
          column,
          () => activateBuiltinFeatureTab(layoutFeatureId, "editor"),
          false,
        ),
      openBesideAgent: (filePath, lineNumber, column) =>
        navigate(
          filePath,
          lineNumber,
          column,
          () => revealEditorBesideAgent(featureId, layoutFeatureId),
          true,
        ),
    }),
    [featureId, layoutFeatureId, navigate],
  );
}

function revealEditorBesideAgent(featureId: number, layoutFeatureId: number): void {
  // The file shows in the built-in Editor, even where a custom tab replaces it.
  showBuiltinTab(layoutFeatureId, "editor");
  const outcome = requestAutoReveal(layoutFeatureId, "editor", "user-link");
  if (outcome === "declined") {
    activateFeatureTab(layoutFeatureId, "editor");
    return;
  }
  // The Editor just landed in a narrow pane beside the agent: give the file
  // its width by tucking the tree away (session-only, the preference stays).
  // Not on later clicks, so a tree the user reopened stays open.
  if (outcome === "split" || outcome === "moved") {
    useEditorStore.getState().initFeature(featureId);
    useEditorStore.getState().hideSidebarBesideAgent(featureId);
  }
}

interface AgentDropZone {
  isDragging: boolean;
  onDragEnter: (e: React.DragEvent<HTMLElement>) => void;
  onDragLeave: (e: React.DragEvent<HTMLElement>) => void;
  onDrop: (e: React.DragEvent<HTMLElement>) => void;
}

export function useAgentDropZone(): AgentDropZone {
  const [isDragging, setIsDragging] = useState(false);
  // `dragenter`/`dragleave` bubble from child elements, so moving the cursor
  // between two children of the section would normally flicker isDragging
  // off then back on. We disambiguate by checking `relatedTarget` — only flip
  // to false when the cursor genuinely leaves the section.
  const onDragEnter = useCallback((event: React.DragEvent<HTMLElement>): void => {
    if (!isFileDragEvent(event)) return;
    setIsDragging(true);
  }, []);
  const onDragLeave = useCallback((event: React.DragEvent<HTMLElement>): void => {
    if (!isFileDragEvent(event)) return;
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setIsDragging(false);
  }, []);
  const onDrop = useCallback((): void => setIsDragging(false), []);
  return { isDragging, onDragEnter, onDragLeave, onDrop };
}

function isFileDragEvent(event: React.DragEvent<HTMLElement>): boolean {
  // Filter out text/link drags so the ring only lights up for actual file
  // attachments. `types` is a DOMStringList in older specs but behaves like
  // an array in Chromium.
  const types = event.dataTransfer?.types;
  if (!types) return false;
  for (const type of types) {
    if (type === "Files") return true;
  }
  return false;
}

export function focusTabTrigger(
  container: HTMLElement,
  layoutFeatureId: number,
  tab: TabKind,
): void {
  const layout = useFeatureLayoutStore.getState().features[layoutFeatureId];
  const paneId = layout ? findPaneContaining(layout.splitRoot, tab)?.id : null;
  const triggers = container.querySelectorAll<HTMLElement>("[data-feature-tab-kind]");
  for (const trigger of triggers) {
    if (trigger.dataset.featureTabKind !== tab) continue;
    if (trigger.dataset.featureId !== String(layoutFeatureId)) continue;
    if (paneId && trigger.closest("[data-pane-id]")?.getAttribute("data-pane-id") !== paneId) {
      continue;
    }
    trigger.focus({ preventScroll: true });
    return;
  }
}

export function useFeatureBlockTabs(args: {
  sessionId: string;
  featureId: number;
  layoutFeatureId: number;
  projectId: number;
  data: ReturnType<typeof useSessionFeatureData>;
  controls: ReturnType<typeof useSessionControls>;
  refs: ReturnType<typeof useSessionRefs>;
  agentVisible: boolean;
  tabReady: NonAgentTabReadiness;
  pluginTabsReady: boolean;
  hotkeysEnabled: boolean;
  sendFromGitTab: (message: string) => void;
  openAgentFileInEditor: OpenDiffInEditor;
  pluginTabsEnabled: boolean;
  openingPreview: boolean;
}): ReturnType<typeof useSessionTabs> {
  return useSessionTabs({
    sessionId: args.sessionId,
    featureId: args.featureId,
    layoutFeatureId: args.layoutFeatureId,
    projectId: args.projectId,
    data: args.data,
    controls: args.controls,
    refs: args.refs,
    agentVisible: args.agentVisible,
    tabReady: args.tabReady,
    pluginTabsReady: args.pluginTabsReady,
    hotkeysEnabled: args.hotkeysEnabled,
    sendFromGitTab: args.sendFromGitTab,
    openAgentFileInEditor: args.openAgentFileInEditor,
    pluginTabsEnabled: args.pluginTabsEnabled,
    openingPreview: args.openingPreview,
  });
}

export function useSessionFeatureActions({
  layoutFeatureId,
  controls,
  refs,
}: {
  layoutFeatureId: number;
  controls: ReturnType<typeof useSessionControls>;
  refs: ReturnType<typeof useSessionRefs>;
}): {
  sendPromptAndFocus: (message: string) => void;
  sendFromGitTab: (message: string) => void;
} {
  const setPaneActiveTab = useFeatureLayoutStore((s) => s.setPaneActiveTab);
  const setRootActive = useCallback(
    (tab: TabKind): void => setPaneActiveTab(layoutFeatureId, ROOT_LEAF_ID, tab),
    [layoutFeatureId, setPaneActiveTab],
  );
  const sendPromptAndFocus = useCallback(
    (message: string): void => {
      controls.ws.sendPrompt(message, { claudeProfile: claudeProfileForPrompt(controls) });
      requestAnimationFrame(() => refs.agent.current?.focusPromptBar());
    },
    [controls, refs.agent],
  );
  const sendFromGitTab = useCallback(
    (message: string): void => {
      sendPromptAndFocus(message);
      setRootActive("agent");
    },
    [sendPromptAndFocus, setRootActive],
  );
  return { sendPromptAndFocus, sendFromGitTab };
}
