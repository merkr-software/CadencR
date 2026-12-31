import type { QueryClient } from "@tanstack/react-query";
import {
  getGetFeatureSettingsQueryKey,
  setFeatureSetting,
  type FeatureSetting,
} from "@/api/generated";
import type { GitViewMode } from "@/components/diff/GitTabToggle";
import { GIT_VIEW_MODE_SETTING } from "@/components/diff/useGitTabViewState";
import { toastError } from "@/lib/api-errors";
import { trackGitView, trackPane } from "@/lib/feature-usage";
import { translateUi } from "@/lib/i18n/ui";
import { showBuiltinTab } from "@/lib/plugin-tabs/builtin-fallback";

/**
 * Puts a conversation's Git tab on one of its views, from outside it; the
 * caller brings the tab on screen. The view is a persisted per-conversation
 * setting, written like the tab's own strip writes it.
 */
export function openGitView(queryClient: QueryClient, featureId: number, view: GitViewMode): void {
  // The view belongs to the built-in Git tab, even where a custom tab replaces it.
  showBuiltinTab(featureId, "git");
  trackPane(featureId, "git");
  trackGitView(view);
  const queryKey = getGetFeatureSettingsQueryKey(featureId);
  const current = queryClient
    .getQueryData<FeatureSetting[]>(queryKey)
    ?.find((setting) => setting.key === GIT_VIEW_MODE_SETTING)?.value;
  if (current === view) return;
  setFeatureSetting(featureId, { key: GIT_VIEW_MODE_SETTING, value: view })
    .then(() => queryClient.invalidateQueries({ queryKey }))
    .catch((error: unknown) =>
      toastError(
        error,
        translateUi("workspace.git.openViewError", "Could not open this view of the Git tab."),
        { featureId },
      ),
    );
}
