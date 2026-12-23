import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  useDeleteFeature,
  useUpdateFeaturePinned,
  useUpdateFeatureStatus,
  type Feature,
} from "@/api/generated";
import {
  adjacentFeature,
  closeFeatureSession,
  navigateToFeatureOrHome,
  removeFeatureFromCachedLists,
} from "@/components/project-feature-navigation";
import { apiErrorMessage } from "@/lib/api-errors";
import { trackFeature } from "@/lib/feature-usage";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { forgetFeatureProject } from "@/lib/plugin-tabs/feature-projects";

interface UseFeatureRowMutationsOptions {
  activeFeatureId: number | null;
  /** The project's active conversations: deleting the open one opens a neighbour. */
  activeFeatures: readonly Feature[];
  projectId: number | null;
}

export interface FeatureRowMutations {
  togglePin: (featureId: number, pinned: boolean) => void;
  unarchive: (featureId: number) => void;
  deleteFeature: (featureId: number) => void;
}

/**
 * The pin, unarchive and delete writes of a conversation row, wherever it is
 * shown. Each refreshes the feature lists once the backend confirms.
 */
export function useFeatureRowMutations({
  activeFeatureId,
  activeFeatures,
  projectId,
}: UseFeatureRowMutationsOptions): FeatureRowMutations {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invalidateFeatures = (): void => void invalidateFeatureLists(queryClient, projectId);
  const { mutate: updatePinned } = useUpdateFeaturePinned({
    mutation: {
      onSuccess: invalidateFeatures,
      onError: (error) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToUpdatePinnedState",
              "Failed to update pinned state",
            ),
          ),
        ),
    },
  });
  const { mutate: updateStatus } = useUpdateFeatureStatus({
    mutation: {
      onSuccess: invalidateFeatures,
      onError: (error) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToUpdateFeatureStatus",
              "Failed to update feature status",
            ),
          ),
        ),
    },
  });
  const { mutate: deleteMutate } = useDeleteFeature({
    mutation: {
      onSuccess: (_data, variables) => {
        removeFeatureFromCachedLists(queryClient, variables.id);
        closeFeatureSession(variables.id);
        forgetFeatureProject(variables.id);
        invalidateFeatures();
      },
      onError: (error) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToDeleteConversation",
              "Failed to delete conversation",
            ),
          ),
        ),
    },
  });
  const togglePin = useCallback(
    (featureId: number, pinned: boolean) => updatePinned({ id: featureId, data: { pinned } }),
    [updatePinned],
  );
  const unarchive = useCallback(
    (featureId: number) => updateStatus({ id: featureId, data: { status: "active" } }),
    [updateStatus],
  );
  // Read when the delete starts, so `deleteFeature` keeps its identity across
  // conversation switches (the dialogs holding it stay memoized).
  const openRef = useRef({ activeFeatureId, activeFeatures });
  openRef.current = { activeFeatureId, activeFeatures };
  // The neighbour is settled when the delete starts: the dialog closes before
  // the request returns, and the cross-project rows' project goes with it.
  const deleteFeature = useCallback(
    (featureId: number): void => {
      trackFeature("conversation_delete");
      const open = openRef.current;
      const leaveFor =
        featureId === open.activeFeatureId ? adjacentFeature(open.activeFeatures, featureId) : null;
      deleteMutate(
        { id: featureId },
        {
          onSuccess: () => {
            if (leaveFor !== null && projectId !== null) {
              navigateToFeatureOrHome(navigate, projectId, leaveFor);
            }
          },
        },
      );
    },
    [deleteMutate, navigate, projectId],
  );
  return useMemo(
    () => ({ togglePin, unarchive, deleteFeature }),
    [deleteFeature, togglePin, unarchive],
  );
}
