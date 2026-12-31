import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";

import {
  getListLayoutsQueryKey,
  useCreateLayout,
  useDeleteLayout,
  useListLayouts,
  useSetDefaultLayout,
  useUpdateLayout,
  type FeatureLayout,
} from "@/api/generated";
import { useForgetLayoutShortcut } from "@/hooks/useLayoutShortcuts";
import { apiErrorMessage } from "@/lib/api-errors";
import { noteUserLayoutChange } from "@/lib/auto-layout/auto-layout-controller";
import {
  parseLayoutState,
  serializeLayoutForSave,
  type FeatureLayoutState,
} from "@/stores/feature-layout-schema";
import {
  selectFeatureLayout,
  useFeatureLayoutStore,
  useLayoutFullscreenStore,
} from "@/stores/feature-layout-store";
import { trackFeature } from "@/lib/feature-usage";

function useLayoutMutationRunner() {
  const queryClient = useQueryClient();
  return useCallback(
    async <T>(
      action: () => Promise<T>,
      errorText: (message: string) => string,
      success?: (result: T) => string,
    ): Promise<T | null> => {
      try {
        const result = await action();
        void queryClient.invalidateQueries({ queryKey: getListLayoutsQueryKey() });
        if (success) toast.success(success(result));
        return result;
      } catch (error) {
        const message = apiErrorMessage(
          error,
          translateUi("workspace.tools.useSavedLayouts.unknownError", "Unknown error"),
        );
        toast.error(errorText(message));
        return null;
      }
    },
    [queryClient],
  );
}

/** Deletes a saved layout, then forgets its shortcut and, if applied here, its mark. */
function useDeleteNamedLayout(
  featureId: number,
  setAppliedLayoutId: (featureId: number, layoutId: number | null) => void,
  runMutation: ReturnType<typeof useLayoutMutationRunner>,
): (id: number) => Promise<void> {
  const deleteMutation = useDeleteLayout();
  const forgetShortcut = useForgetLayoutShortcut();
  return useCallback(
    async (id: number): Promise<void> => {
      const result = await runMutation(
        () => deleteMutation.mutateAsync({ id }),
        (message) =>
          translateUi(
            "workspace.tools.useSavedLayouts.deleteFailed",
            "Could not delete layout: {{message}}",
            { message },
          ),
        () => translateUi("workspace.tools.useSavedLayouts.deleted", "Layout deleted"),
      );
      if (result === null) return;
      void forgetShortcut(id);
      const applied = selectFeatureLayout(featureId)(
        useFeatureLayoutStore.getState(),
      ).appliedLayoutId;
      if (applied === id) setAppliedLayoutId(featureId, null);
    },
    [deleteMutation, featureId, forgetShortcut, runMutation, setAppliedLayoutId],
  );
}

function useNamedLayoutMutations(
  featureId: number,
  setAppliedLayoutId: (featureId: number, layoutId: number | null) => void,
) {
  const createMutation = useCreateLayout();
  const updateMutation = useUpdateLayout();
  const setDefaultMutation = useSetDefaultLayout();
  const runMutation = useLayoutMutationRunner();
  const saveAsNew = useCallback(
    async (name: string): Promise<FeatureLayout | null> => {
      const current = selectFeatureLayout(featureId)(useFeatureLayoutStore.getState());
      const config = serializeLayoutForSave(current);
      const created = await runMutation(
        () => createMutation.mutateAsync({ data: { name, config } }),
        (message) =>
          translateUi(
            "workspace.tools.useSavedLayouts.saveFailed",
            "Could not save layout: {{message}}",
            { message },
          ),
        (layout) =>
          translateUi("workspace.tools.useSavedLayouts.saved", 'Layout "{{name}}" saved', {
            name: layout.name,
          }),
      );
      if (created) setAppliedLayoutId(featureId, created.id);
      return created;
    },
    [createMutation, featureId, runMutation, setAppliedLayoutId],
  );
  const updateExisting = useCallback(
    (id: number): Promise<FeatureLayout | null> => {
      const current = selectFeatureLayout(featureId)(useFeatureLayoutStore.getState());
      return runMutation(
        () =>
          updateMutation.mutateAsync({
            id,
            data: { config: serializeLayoutForSave(current) },
          }),
        (message) =>
          translateUi(
            "workspace.tools.useSavedLayouts.updateFailed",
            "Could not update layout: {{message}}",
            { message },
          ),
        (layout) =>
          translateUi("workspace.tools.useSavedLayouts.updated", 'Layout "{{name}}" updated', {
            name: layout.name,
          }),
      );
    },
    [featureId, runMutation, updateMutation],
  );
  const setDefault = useCallback(
    async (id: number): Promise<void> => {
      await runMutation(
        () => setDefaultMutation.mutateAsync({ id }),
        (message) =>
          translateUi(
            "workspace.tools.useSavedLayouts.setDefaultFailed",
            "Could not set default: {{message}}",
            { message },
          ),
        (layout) =>
          translateUi(
            "workspace.tools.useSavedLayouts.defaultUpdated",
            '"{{name}}" is now the default layout',
            { name: layout.name },
          ),
      );
    },
    [runMutation, setDefaultMutation],
  );
  const deleteLayout = useDeleteNamedLayout(featureId, setAppliedLayoutId, runMutation);
  return useMemo(
    () => ({ saveAsNew, updateExisting, setDefault, deleteLayout }),
    [deleteLayout, saveAsNew, setDefault, updateExisting],
  );
}

/**
 * UX wrapper around the `feature_layouts` CRUD endpoints. Owns:
 *   - List of saved layouts + the current default.
 *   - Save current as new / update existing / select / set default / delete.
 *   - Applying a layout: hydrates the current per-feature layout state.
 *     Current layout state is persisted separately in `feature_settings`;
 *     explicit saves (Save as new / Update X) only manage named templates.
 */
export function useSavedLayouts(featureId: number) {
  const layoutsQuery = useListLayouts();
  const setAppliedLayoutId = useFeatureLayoutStore((s) => s.setAppliedLayoutId);
  const layouts = useMemo(() => layoutsQuery.data ?? [], [layoutsQuery.data]);
  const defaultLayout = useMemo(() => layouts.find((l) => l.is_default) ?? null, [layouts]);
  const { saveAsNew, updateExisting, setDefault, deleteLayout } = useNamedLayoutMutations(
    featureId,
    setAppliedLayoutId,
  );

  const apply = useApplySavedLayout(featureId);

  return useMemo(
    () => ({
      layouts,
      defaultLayout,
      isLoading: layoutsQuery.isLoading,
      saveAsNew,
      updateExisting,
      setDefault,
      deleteLayout,
      apply,
    }),
    [
      layouts,
      defaultLayout,
      layoutsQuery.isLoading,
      saveAsNew,
      updateExisting,
      setDefault,
      deleteLayout,
      apply,
    ],
  );
}

/**
 * Applies a saved layout to a feature: copies its config into the in-memory
 * store (the feature's current layout then persists as any edit does). A
 * layout picked while in fullscreen is one the user wants to see, so it ends
 * fullscreen mode.
 */
export function useApplySavedLayout(featureId: number): (layout: FeatureLayout) => void {
  const setStoreState = useFeatureLayoutStore((s) => s.setState);
  return useCallback(
    (layout: FeatureLayout): void => {
      const parsed = parseLayoutState(layout.config);
      if (!parsed) {
        toast.error(
          translateUi(
            "workspace.tools.useSavedLayouts.malformed",
            'Layout "{{name}}" is malformed.',
            { name: layout.name },
          ),
        );
        return;
      }
      // A template carries no size memory; keep what auto layout learned here.
      const next: FeatureLayoutState = {
        ...parsed,
        appliedLayoutId: layout.id,
        autoShares: useFeatureLayoutStore.getState().features[featureId]?.autoShares,
      };
      noteUserLayoutChange(featureId, { structural: true });
      setStoreState(featureId, next);
      trackFeature("layout_apply");
      useLayoutFullscreenStore.getState().exit();
    },
    [featureId, setStoreState],
  );
}
