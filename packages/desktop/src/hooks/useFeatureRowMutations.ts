import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import {
  getGetFeatureQueryKey,
  useDeleteFeature,
  useUpdateFeaturePinned,
  useUpdateFeatureStatus,
  type Feature,
} from "@/api/generated";
import {
  adjacentFeature,
  forgetDeletedFeature,
  leaveConversation,
} from "@/components/project-feature-navigation";
import { apiErrorMessage } from "@/lib/api-errors";
import { trackFeature } from "@/lib/feature-usage";
import { invalidateFeatureLists } from "@/lib/featureUpdated";

interface UseFeatureRowMutationsOptions {
  activeFeatureId: number | null;
  /** The project's active conversations: deleting the open one opens a neighbour. */
  activeFeatures: readonly Feature[];
  projectId: number | null;
}

/** Deletes a conversation; `onDeleted` runs once it is deleted and, when it was open, left. */
export type DeleteFeature = (featureId: number, onDeleted?: () => void) => void;

export interface FeatureRowMutations {
  togglePin: (featureId: number, pinned: boolean) => void;
  unarchive: (featureId: number) => void;
  deleteFeature: DeleteFeature;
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
  // Awaited, so the write stays pending until what is on screen (the phone
  // header's actions) shows its result.
  const refreshFeature = (_data: unknown, { id }: { id: number }): Promise<void> => {
    invalidateFeatures();
    // Joins the refetch the backend's own `feature_event` may have started.
    return queryClient.invalidateQueries(
      { queryKey: getGetFeatureQueryKey(id) },
      { cancelRefetch: false },
    );
  };
  const { mutate: updatePinned } = useUpdateFeaturePinned({
    mutation: {
      onSuccess: refreshFeature,
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToUpdatePinnedState",
              "Failed to update pinned state",
            ),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  const { mutate: updateStatus } = useUpdateFeatureStatus({
    mutation: {
      onSuccess: refreshFeature,
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToUpdateFeatureStatus",
              "Failed to update feature status",
            ),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  const { mutateAsync: deleteMutate } = useDeleteFeature({
    mutation: {
      onSuccess: (_data, variables) => {
        forgetDeletedFeature(queryClient, variables.id);
        invalidateFeatures();
      },
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi(
              "sidebar.useFeatureRowMutations.failedToDeleteConversation",
              "Failed to delete conversation",
            ),
          ),
          { scope: { featureId: variables.id } },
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
    (featureId: number, onDeleted?: () => void): void => {
      trackFeature("conversation_delete");
      const open = openRef.current;
      const leaveFor =
        featureId === open.activeFeatureId ? adjacentFeature(open.activeFeatures, featureId) : null;
      // The promise, not a per-call `onSuccess`: a second delete drops that one.
      deleteMutate({ id: featureId }).then(
        () => {
          if (leaveFor !== null && projectId !== null) {
            leaveConversation(navigate, projectId, leaveFor?.id);
          }
          onDeleted?.();
        },
        // The mutation's `onError` reports a failure.
        () => undefined,
      );
    },
    [deleteMutate, navigate, projectId],
  );
  return useMemo(
    () => ({ togglePin, unarchive, deleteFeature }),
    [deleteFeature, togglePin, unarchive],
  );
}
