import { translateUi } from "@/lib/i18n/ui";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { EditorOpenFileParams } from "@cadencr/tab-sdk/protocol";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { editorNavigation } from "@/lib/editors/editor-runtime";
import { readEditorTarget } from "@/lib/editors/editor-query";
import {
  rememberEditorFile,
  resolveEditorNavigationTarget,
  setEditorFallback,
  useEditorNavigationStore,
} from "@/lib/editors/editor-navigation-store";
import { hasUnsavedEditorWork } from "@/stores/editor-helpers";
import { useEditorStore } from "@/stores/editor-store";
import { activateBuiltinFeatureTab } from "@/lib/plugin-tabs/builtin-fallback";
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
  getFocusedTab,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";

export type OpenEditorFile = (
  path: string,
  line?: number,
  column?: number,
  reveal?: () => void,
) => void;
interface NavigationOptions {
  paneId?: string;
  reveal?: () => void;
  layoutFeatureId?: number;
}

/** Leaving the editor cancels the request's claim to focus, even if the user returns. */
function trackEditorFocus(layoutFeatureId: number, activity: WorkspaceActivity) {
  const selectLayout = selectFeatureLayout(layoutFeatureId);
  const editorFocused = (state: ReturnType<typeof useFeatureLayoutStore.getState>): boolean =>
    getFocusedTab(selectLayout(state)) === "editor";
  let allowed = activity.isActive();
  const stopLayout = useFeatureLayoutStore.subscribe((state, previous) => {
    if (!allowed || selectLayout(state) === selectLayout(previous)) return;
    if (editorFocused(previous) && !editorFocused(state)) allowed = false;
  });
  const stopActivity = activity.subscribe(() => {
    if (!activity.isActive()) allowed = false;
  });
  return {
    canReveal: () => allowed && activity.isActive(),
    canFocus: () =>
      allowed && activity.isActive() && editorFocused(useFeatureLayoutStore.getState()),
    stop: () => {
      stopLayout();
      stopActivity();
    },
  };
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
      );
      const layoutFeatureId = options.layoutFeatureId ?? featureId;
      const focus = trackEditorFocus(layoutFeatureId, activity);
      const show = options.reveal ?? (() => activateBuiltinFeatureTab(layoutFeatureId, "editor"));
      const fallback = (file: EditorOpenFileParams): void => {
        const editor = useEditorStore.getState();
        editor.initFeature(featureId);
        const paneId =
          options.paneId ?? useEditorStore.getState().features[featureId]?.activePaneId ?? "main";
        const parsed = Number.parseInt(maxTabsValue ?? "10", 10);
        editor.openFile(
          featureId,
          paneId,
          file.path,
          Number.isFinite(parsed) ? parsed : 10,
          file.line,
          file.column,
        );
        requestCodeMirrorFocus(featureId, focus.canFocus);
      };
      const cachedBackend = queryClient.getQueryData<SettingValueResponse>(
        getGetWorkspaceSettingQueryKey(EDITOR_BACKEND_KEY),
      );
      const cachedVim = queryClient.getQueryData<SettingValueResponse>(
        getGetWorkspaceSettingQueryKey("editor_vim_mode_level"),
      );
      let targetId = resolveEditorId(cachedBackend?.value, cachedVim?.value ?? "0");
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
            reveal: () => {
              if (focus.canReveal()) show();
            },
            fallback,
            canFocus: focus.canFocus,
            isCurrent: () => {
              const backend = queryClient.getQueryData<SettingValueResponse>(
                getGetWorkspaceSettingQueryKey(EDITOR_BACKEND_KEY),
              );
              const vim = queryClient.getQueryData<SettingValueResponse>(
                getGetWorkspaceSettingQueryKey("editor_vim_mode_level"),
              );
              return !backend || resolveEditorId(backend.value, vim?.value ?? "0") === targetId;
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
    (path, line, column, reveal) =>
      navigate(featureId, { path, line, column }, { paneId, layoutFeatureId, reveal }),
    [featureId, layoutFeatureId, navigate, paneId],
  );
}
