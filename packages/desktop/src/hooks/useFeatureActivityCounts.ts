import { translateUi } from "@/lib/i18n/ui";
import { useEffect, useMemo } from "react";
import { toast } from "@/lib/toast";
import { useListFeatureActivity } from "@/api/generated";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { showBrowserError } from "@/components/browser/browser-errors";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  FEATURE_ACTIVITY_ERROR_TOAST_ID,
  featureActivityParams,
  sidebarPollInterval,
} from "@/lib/sidebar-queries";
import { useSidebarLiveSources } from "@/hooks/useSidebarLiveSources";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { useBrowserStore } from "@/stores/browser-store";

interface FeatureActivityCounts {
  shellCountsByFeatureId: Map<number, number>;
  browserCountsByFeatureId: Record<number, number>;
  downloadCountsByFeatureId: Record<number, number>;
}

export function useFeatureActivityCounts(projectId: number): FeatureActivityCounts {
  const { collapsed } = useSidebarCollapsed();
  const live = useSidebarLiveSources();
  // Archived rows still surface a shell badge and the "Close N shells"
  // affordance — archiving a feature doesn't kill its shells by default — so we
  // must keep `include_archived: true` to see those PTYs. Pause polling while
  // the sidebar is hidden (collapsed on desktop or closed drawer on phone);
  // opening it immediately resumes fresh fetches.
  const activityQuery = useListFeatureActivity(featureActivityParams(projectId), {
    query: {
      enabled: !collapsed,
      refetchInterval: (query) => sidebarPollInterval(live, (query.state.data?.length ?? 0) > 0),
    },
  });
  const browserCountsByFeatureId = useBrowserStore((state) => state.countsByScope);
  const downloadCountsByFeatureId = useBrowserStore((state) => state.activeDownloadCountsByScope);

  useEffect(() => {
    if (!activityQuery.error) return;
    toast.error(
      apiErrorMessage(
        activityQuery.error,
        translateUi("sidebar.activity.loadError", "Failed to load sidebar activity"),
      ),
      {
        id: FEATURE_ACTIVITY_ERROR_TOAST_ID,
      },
    );
  }, [activityQuery.error]);

  const shellCountsByFeatureId = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of activityQuery.data ?? []) {
      counts.set(item.feature_id, item.shell_count);
    }
    return counts;
  }, [activityQuery.data]);

  return useMemo(
    () => ({ shellCountsByFeatureId, browserCountsByFeatureId, downloadCountsByFeatureId }),
    [browserCountsByFeatureId, downloadCountsByFeatureId, shellCountsByFeatureId],
  );
}

/**
 * Keeps `useBrowserStore`'s per-conversation tab and download counts in sync
 * with the desktop shell. Mount once (the sidebar does): every row reads the
 * store, whichever project sections happen to be expanded.
 */
export function useBrowserActivityBridge(): void {
  useEffect(() => {
    if (!isDesktopShell()) return;
    let alive = true;
    let downloadRevision = 0;
    void desktopBridge
      .listBrowserTabCountsByScope()
      .then((counts) => {
        if (alive) useBrowserStore.getState().setCountsByScope(counts);
      })
      .catch((error: unknown) => {
        showBrowserError(
          error,
          translateUi("sidebar.activity.browserCountsError", "Failed to load browser tab counts"),
        );
      });
    const unsubscribe = desktopBridge.onBrowserTabCounts((counts) => {
      useBrowserStore.getState().setCountsByScope(counts);
    });
    const initialDownloadRevision = downloadRevision;
    const unsubscribeDownloads = desktopBridge.onBrowserDownloadCounts((counts) => {
      downloadRevision += 1;
      useBrowserStore.getState().setActiveDownloadCountsByScope(counts);
    });
    void desktopBridge
      .listBrowserDownloadCountsByScope()
      .then((counts) => {
        if (alive && downloadRevision === initialDownloadRevision) {
          useBrowserStore.getState().setActiveDownloadCountsByScope(counts);
        }
      })
      .catch((error: unknown) => {
        if (alive && downloadRevision === initialDownloadRevision) {
          showBrowserError(
            error,
            translateUi(
              "sidebar.activity.downloadCountsError",
              "Failed to load browser download counts",
            ),
          );
        }
      });
    return () => {
      alive = false;
      unsubscribe();
      unsubscribeDownloads();
    };
  }, []);
}
