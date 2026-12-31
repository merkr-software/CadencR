import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { Feature } from "@/api/generated";
import type { FeatureNavigate } from "@/lib/feature-focus-handoff";
import { openGitView } from "@/lib/open-git-view";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { useViewedPrStore } from "@/stores/viewed-pr-store";

/**
 * Opens a conversation's pull request in its Git tab: the conversation, the
 * Git tab, its PR view, and that proposal among the conversation's (`null` for
 * the current branch's).
 *
 * The tab rides the navigation's `focusTab`, which waits for the layout to
 * hydrate; a conversation already open is switched directly, since navigating
 * to the URL it is already on requests nothing new.
 */
export function useOpenFeaturePr(
  feature: Feature,
  onNavigate: FeatureNavigate,
): (prNumber: number | null) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (prNumber: number | null): void => {
      useViewedPrStore.getState().setViewedPr(feature.id, prNumber);
      openGitView(queryClient, feature.id, "pr");
      // Only a hydrated layout: seeding one would shadow the saved layout.
      if (useFeatureLayoutStore.getState().features[feature.id]) {
        activateFeatureTab(feature.id, "git");
      }
      onNavigate(feature, { focusTab: "git" });
    },
    [feature, onNavigate, queryClient],
  );
}
