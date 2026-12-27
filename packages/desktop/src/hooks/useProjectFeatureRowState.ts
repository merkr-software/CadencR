import { useGetStats, type Feature, type GitStats, type PrStatusSnapshot } from "@/api/generated";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import type { DebouncedCallback } from "@/hooks/useDebouncedCallback";
import { useProjectGit } from "@/hooks/useProjectGit";
import { useFeaturePrefetch } from "@/hooks/useConversationPreloadIntent";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { useIsRouteFeature } from "@/hooks/useRouteFeatureIds";
import type { Attention } from "@/lib/sidebar-attention";
import {
  selectGitCheckoutReadable,
  selectGitWorktreeError,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import { useIsSidebarPointedFeature } from "@/stores/sidebar-pointed-feature-store";
import { useFeatureRunningSubagentCount } from "@/stores/session-status-selectors";

export interface ProjectFeatureRowState {
  attention: Attention;
  runningSubagentCount: number;
  prStatus: PrStatusSnapshot | undefined;
  gitStats: GitStats | undefined;
  isActive: boolean;
  isArchived: boolean;
  isPinned: boolean;
  /** Pointed at from elsewhere (an agent message's sender): the row lights up. */
  isPointed: boolean;
  /** On hover and focus; `cancel` when the pointer or focus leaves the row. */
  prefetchFeature: DebouncedCallback<[]>;
}

/**
 * Everything a sidebar feature row derives from stores and queries, kept out of
 * the component so its render stays readable.
 *
 * Returns a plain literal rather than a memo: the row destructures it on the
 * spot and passes the individual values down, so no `React.memo` downstream
 * ever observes the object's identity.
 */
export function useProjectFeatureRowState(
  feature: Feature,
  projectId: number,
  /** Whether this is the sidebar's active conversation: a boolean, so only the two rows a switch flips re-render. */
  isActive: boolean,
  hasLiveWorktree: boolean,
  /** Conversations folded under this row; their most urgent state shows here. */
  hiddenDescendantIds?: readonly number[],
): ProjectFeatureRowState {
  // Pending request > working > unread reply > idle, across the row and any
  // collapsed children. Subscribes to just those ids, so another
  // conversation's status push doesn't re-render this row.
  const { collapsed } = useSidebarCollapsed();
  const attention = useFeatureAttention(feature.id, hiddenDescendantIds);
  const runningSubagentCount = useFeatureRunningSubagentCount(feature.id);
  const prStatus = usePrStatusStore(selectPrStatus(feature.id));
  // Inactive rows share the project's last result without starting a request.
  const git = useProjectGit(projectId, !collapsed && (isActive || hasLiveWorktree));
  const isOpen = useIsRouteFeature(feature.id);
  const isCheckoutReadable = useGitStatusStore(
    selectGitCheckoutReadable(isOpen ? feature.id : null),
  );
  const isWorktreeGone = useGitStatusStore(selectGitWorktreeError(feature.id)) != null && isOpen;
  const { data: gitStats } = useGetStats(
    { feature_id: feature.id, mode: "worktree" },
    {
      query: {
        // Limit fan-out: fetch only while the sidebar is visible, and only for
        // live worktrees or the conversation on screen, whose Git tab makes the
        // same request once the checkout answers. Other rows reuse the cache.
        enabled:
          !collapsed && git.hasGit === true && (isOpen ? isCheckoutReadable : hasLiveWorktree),
        refetchInterval: 5 * 60 * 1000,
        retry: false,
      },
    },
  );
  const prefetchFeature = useFeaturePrefetch(feature.id, projectId);
  const isPointed = useIsSidebarPointedFeature(feature.id);

  return {
    attention,
    runningSubagentCount,
    prStatus: git.hasGit === false ? undefined : prStatus,
    gitStats: git.hasGit === false || isWorktreeGone ? undefined : gitStats,
    isActive,
    isArchived: feature.status === "archived",
    isPinned: feature.is_pinned,
    isPointed,
    prefetchFeature,
  };
}
