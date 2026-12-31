import { translateUi } from "@/lib/i18n/ui";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import type { EditorOpenFileParams } from "@cadencr/tab-sdk/protocol";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { editorNavigation } from "@/lib/editors/editor-runtime";
import { readEditorTarget } from "@/lib/editors/editor-query";
import {
  clearBuiltinEditorOverride,
  rememberEditorFile,
  resolveEditorNavigationTarget,
  setBuiltinEditorOverride,
  setEditorFallback,
  useEditorNavigationStore,
} from "@/lib/editors/editor-navigation-store";
import { isAbsolutePath } from "@/lib/relative-path";
import { hasUnsavedEditorWork } from "@/stores/editor-helpers";
import { useEditorStore } from "@/stores/editor-store";
import { trackPane } from "@/lib/feature-usage";
import { activateBuiltinFeatureTab, isReplacementShown } from "@/lib/plugin-tabs/builtin-fallback";
import { useIsMobile } from "./useIsMobile";
import { useSetting } from "./useSetting";
import { apiErrorMessage } from "@/lib/api-errors";
import { requestCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import { EDITOR_BACKEND_KEY, resolveEditorId } from "@/lib/editors/editor-registry";
import { getGetWorkspaceSettingQueryKey, type SettingValueResponse } from "@/api/generated";
import { useFeatureLayoutContext } from "@/components/feature-layout/FeatureLayoutContext";
import {
  useWorkspaceActivity,
  type WorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import {
  getFocusedLeaf,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { requestTabMount } from "@/stores/tab-host-registry";

interface OpenEditorFileOptions {
  /** True when the target file lives outside the feature's active workspace. */
  outsideWorkspace?: boolean;
}

export type OpenEditorFile = (
  path: string,
  line?: number,
  column?: number,
  reveal?: () => void,
  options?: OpenEditorFileOptions,
) => void;
interface NavigationOptions extends OpenEditorFileOptions {
  paneId?: string;
  reveal?: () => void;
  layoutFeatureId?: number;
}

/** A focus change cancels the request's claim to focus, even if the user returns. */
function trackEditorFocus(layoutFeatureId: number, activity: WorkspaceActivity) {
  const selectLayout = selectFeatureLayout(layoutFeatureId);
  let allowed = activity.isActive();
  let revealing = false;
  const stopLayout = useFeatureLayoutStore.subscribe((state, previous) => {
    if (!allowed || revealing) return;
    const layout = selectLayout(state);
    const previousLayout = selectLayout(previous);
    if (layout === previousLayout) return;
    const focused = getFocusedLeaf(layout);
    const previouslyFocused = getFocusedLeaf(previousLayout);
    if (
      focused?.id !== previouslyFocused?.id ||
      focused?.activeTabId !== previouslyFocused?.activeTabId
    ) {
      allowed = false;
    }
  });
  const stopActivity = activity.subscribe(() => {
    if (!activity.isActive()) allowed = false;
  });
  return {
    reveal: (show: () => void): boolean => {
      if (!allowed || !activity.isActive()) return false;
      // The reveal can move focus to the editor synchronously.
      revealing = true;
      try {
        show();
      } finally {
        revealing = false;
      }
      return true;
    },
    canFocus: () =>
      allowed &&
      activity.isActive() &&
      getFocusedLeaf(selectLayout(useFeatureLayoutStore.getState()))?.activeTabId === "editor",
    stop: () => {
      stopLayout();
      stopActivity();
    },
  };
}

function openInCodeMirror(
  featureId: number,
  file: EditorOpenFileParams,
  paneIdOverride: string | undefined,
  maxTabsValue: string | null | undefined,
  canFocus: () => boolean,
): void {
  const editor = useEditorStore.getState();
  editor.initFeature(featureId);
  const paneId =
    paneIdOverride ?? useEditorStore.getState().features[featureId]?.activePaneId ?? "main";
  const parsed = Number.parseInt(maxTabsValue ?? "10", 10);
  editor.openFile(
    featureId,
    paneId,
    file.path,
    Number.isFinite(parsed) ? parsed : 10,
    file.line,
    file.column,
  );
  requestCodeMirrorFocus(featureId, canFocus);
}

function activateOutsideWorkspaceOverride(featureId: number, backendId: string): string {
  const reason = translateUi(
    "workspace.editor.openEditorFile.outsideWorktreeBuiltin",
    "File is outside the worktree — opened in CodeMirror.",
  );
  setBuiltinEditorOverride(featureId, backendId, reason);
  toast.info?.(reason, { id: `editor-outside-worktree:${featureId}` });
  return reason;
}

function clearOutsideWorkspaceOverrideForBackend(featureId: number, backendId: string): void {
  if (useEditorNavigationStore.getState().builtinOverrides[featureId]?.backendId === backendId) {
    clearBuiltinEditorOverride(featureId);
  }
}

function readCachedEditorId(queryClient: ReturnType<typeof useQueryClient>): {
  hasBackend: boolean;
  id: string;
} {
  const backend = queryClient.getQueryData<SettingValueResponse>(
    getGetWorkspaceSettingQueryKey(EDITOR_BACKEND_KEY),
  );
  const vim = queryClient.getQueryData<SettingValueResponse>(
    getGetWorkspaceSettingQueryKey("editor_vim_mode_level"),
  );
  return { hasBackend: Boolean(backend), id: resolveEditorId(backend?.value, vim?.value ?? "0") };
}

/** All user file navigation enters here; Preview keeps its separate action. */
export function useEditorFileNavigator() {
  const queryClient = useQueryClient();
  const mobile = useIsMobile();
  const activity = useWorkspaceActivity();
  const { value: maxTabsValue } = useSetting("editor_max_tabs");
  return useCallback(
    (featureId: number, params: EditorOpenFileParams, options: NavigationOptions = {}) => {
      const path = params.path;
      const pending = toast.loading(
        translateUi("workspace.editor.openEditorFile.opening", "Opening {{path}}…", { path }),
        { scope: { featureId } },
      );
      const layoutFeatureId = options.layoutFeatureId ?? featureId;
      const focus = trackEditorFocus(layoutFeatureId, activity);
      const show = options.reveal ?? (() => activateBuiltinFeatureTab(layoutFeatureId, "editor"));
      const outsideWorkspace =
        options.outsideWorkspace ?? (isAbsolutePath(params.path) || params.path.startsWith("~/"));
      let targetId = readCachedEditorId(queryClient).id;
      void (async () => {
        try {
          await editorNavigation.open({
            featureId,
            target: async () => {
              const target = await readEditorTarget(
                queryClient,
                featureId,
                { desktop: pluginTabsAvailable(), mobile },
                (id) => {
                  targetId = id;
                },
              );
              targetId = target.id;
              const previous = useEditorNavigationStore.getState().fallbacks[featureId];
              return resolveEditorNavigationTarget(
                target,
                previous,
                hasUnsavedEditorWork(useEditorStore.getState().features[featureId]),
              );
            },
            params,
            outsideWorkspace,
            reveal: () => {
              if (!focus.reveal(show)) return false;
              trackPane(layoutFeatureId, "editor");
              return true;
            },
            preparePluginSurface: () =>
              activity.isActive() &&
              !isReplacementShown(layoutFeatureId, "editor") &&
              requestTabMount(layoutFeatureId, "editor"),
            fallback: (file) =>
              openInCodeMirror(featureId, file, options.paneId, maxTabsValue, focus.canFocus),
            onOutsideWorkspaceBuiltin: (id) => activateOutsideWorkspaceOverride(featureId, id),
            onPluginWorkspaceOpen: (id) => clearOutsideWorkspaceOverrideForBackend(featureId, id),
            canFocus: focus.canFocus,
            isCurrent: () => {
              const cached = readCachedEditorId(queryClient);
              return !cached.hasBackend || cached.id === targetId;
            },
            opened: (file) => rememberEditorFile(featureId, targetId, file),
            failed: (reason) => setEditorFallback(featureId, targetId, reason),
          });
        } catch (error: unknown) {
          toast.error(
            apiErrorMessage(
              error,
              translateUi("workspace.editor.openEditorFile.cannotOpen", "Cannot open file"),
            ),
            { scope: { featureId } },
          );
        } finally {
          focus.stop();
          toast.dismiss(pending);
        }
      })();
    },
    [activity, maxTabsValue, mobile, queryClient],
  );
}

export function useOpenEditorFile(
  featureId: number,
  { paneId }: { paneId?: string } = {},
): OpenEditorFile {
  const navigate = useEditorFileNavigator();
  const layoutFeatureId = useFeatureLayoutContext()?.featureId ?? featureId;
  return useCallback(
    (path, line, column, reveal, options) =>
      navigate(
        featureId,
        { path, line, column },
        { paneId, layoutFeatureId, reveal, outsideWorkspace: options?.outsideWorkspace },
      ),
    [featureId, layoutFeatureId, navigate, paneId],
  );
}
