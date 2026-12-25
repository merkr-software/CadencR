import { memo, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetGitStatusQueryKey, getGitStatus, useGetGitStatus } from "@/api/generated";
import {
  useSettledWorkspaceActive,
  useWorkspaceActivity,
  whileActive,
} from "@/components/workspace-pool/workspace-activity";
import { apiErrorCode, apiErrorMessage, WORKTREE_UNAVAILABLE } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { clearGitCheckoutQueries, renewGitCheckoutQueries } from "@/stores/git-status-queries";
import { notifyGitStatusHealth } from "@/stores/git-status-health";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { useGitStatusSubscription } from "@/hooks/useGitStatusSubscription";

interface FeatureGitStatusSyncProps {
  featureId: number;
  enabled: boolean;
}

/**
 * Feeds a conversation's Git status store, as a childless leaf.
 *
 * Its hooks follow whether the workspace is on screen and what the live
 * subscription answered, so they render several times per conversation switch.
 * Keep both in this leaf so neither re-renders the workspace root.
 */
export const FeatureGitStatusSync = memo(function FeatureGitStatusSync({
  featureId,
  enabled,
}: FeatureGitStatusSyncProps): null {
  useGitStatusSubscription(enabled ? featureId : null);
  useInitialGitStatus(featureId, enabled);
  return null;
});

/** How long a conversation shown again leaves its live subscription to answer first. */
const LIVE_ANSWER_WAIT_MS = 500;

/**
 * Asks for the Git status over HTTP while the live subscription has not answered.
 *
 * At once for a first view (installing a watcher can take long) and for a fresh
 * subscription of the conversation on screen (retry, new worktree). A workspace
 * shown again asks only if its subscription has not answered after
 * {@link LIVE_ANSWER_WAIT_MS}, or at once without a socket; one being left never
 * asks. Work that closed while hidden (`enabled`) reopens as a first view.
 */
function useInitialGitStatus(featureId: number, enabled: boolean): void {
  const activity = useWorkspaceActivity();
  const active = useSettledWorkspaceActive();
  const queryClient = useQueryClient();
  const isConnected = useSessionStatusStore((state) => state.isConnected);
  const answered = useGitStatusStore(
    (state) => state.subscriptionByFeature[featureId] === "answered",
  );
  const [awaitingLive, setAwaitingLive] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    const filters = { queryKey: getGetGitStatusQueryKey({ feature_id: featureId }), exact: true };
    let shownAgain = false;
    const stopFollowing = whileActive(activity, () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (shownAgain) {
        // Back before the hide settled: no render asks again for what it cancelled.
        if (!useSessionStatusStore.getState().isConnected) {
          void queryClient.refetchQueries({ ...filters, type: "active" });
        }
        timer = setTimeout(() => setAwaitingLive(false), LIVE_ANSWER_WAIT_MS);
      }
      shownAgain = true;
      return () => {
        clearTimeout(timer);
        // Not in a transition: a late one would overwrite what the next view decides.
        setAwaitingLive(true);
        void queryClient.cancelQueries(filters);
      };
    });
    return () => {
      stopFollowing();
      setAwaitingLive(false);
    };
  }, [activity, enabled, featureId, queryClient]);
  const params = { feature_id: featureId };
  // Leaving ends the subscription before `active` settles: `awaitingLive` covers the gap.
  const wanted = enabled && active && !answered && !(awaitingLive && isConnected);
  useGetGitStatus(params, {
    query: {
      enabled: wanted,
      staleTime: 0,
      retry: (failures, error) => failures < 1 && apiErrorCode(error) !== WORKTREE_UNAVAILABLE,
      // Hydrate only from a request made for this view. Cached successes and
      // requests overtaken by a WS result cannot restore an earlier checkout.
      queryFn: async ({ signal }) => {
        const before = useGitStatusStore.getState();
        const health = before.healthByFeature[featureId];
        const isCurrent = (): boolean => {
          const now = useGitStatusStore.getState();
          return (
            !signal.aborted &&
            activity.isActive() &&
            now.subscriptionByFeature[featureId] !== "answered" &&
            now.healthByFeature[featureId] === health &&
            now.hydrationEpoch[featureId] === before.hydrationEpoch[featureId] &&
            now.watcherEpoch[featureId] === before.watcherEpoch[featureId]
          );
        };
        try {
          const status = await getGitStatus(params, signal);
          if (isCurrent()) {
            if (!useGitStatusStore.getState().byFeature[featureId]) {
              renewGitCheckoutQueries(queryClient, featureId);
            }
            before.hydrateStatus(featureId, status);
            if (health?.statusError) {
              notifyGitStatusHealth(
                featureId,
                health,
                useGitStatusStore.getState().healthByFeature[featureId],
              );
            }
          }
          return status;
        } catch (error) {
          if (isCurrent()) {
            const code = apiErrorCode(error) ?? undefined;
            before.hydrateStatus(
              featureId,
              apiErrorMessage(
                error,
                translateUi("workspace.git.status.failedToLoad", "Failed to load Git status"),
              ),
              code,
            );
            if (code === WORKTREE_UNAVAILABLE && health?.statusErrorCode !== code) {
              clearGitCheckoutQueries(queryClient, featureId);
            }
          }
          throw error;
        }
      },
    },
  });
}
