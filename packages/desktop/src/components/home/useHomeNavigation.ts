import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { GitViewMode } from "@/components/diff/GitTabToggle";
import { runGitAction } from "@/components/git-actions/git-action-host";
import type { GitAction } from "@/components/git-actions/useGitAction";
import { openFeaturePort } from "@/hooks/useOpenFeaturePort";
import { revealOrActivateFeatureTab } from "@/lib/auto-layout/auto-layout-controller";
import { trackPane } from "@/lib/feature-usage";
import { openGitView } from "@/lib/open-git-view";
import type { TabKind } from "@/stores/feature-layout-schema";
import { activateFeatureTab } from "@/stores/feature-layout-store";
import {
  requestDiffFile,
  requestTranscriptReveal,
  type DiffFileView,
} from "@/stores/view-request-store";
import { useViewedPrStore } from "@/stores/viewed-pr-store";
import type { HomeConversation } from "./home-conversation";

/** Where a section of Home leads: the tab that has the whole story, on the right view of it. */
export interface HomeNavigation {
  showAgent: () => void;
  openTab: (tab: TabKind) => void;
  openGit: (view: GitViewMode) => void;
  /** One file's changes, in the diff it was listed from. */
  openFileDiff: (view: DiffFileView, file: string) => void;
  /** One of the conversation's pull requests; `null` for the current branch's. */
  openPr: (prNumber: number | null) => void;
  openPort: (port: number) => void;
  /** Opens the dialog of one of the header's Git actions. */
  runGit: (action: GitAction) => void;
  /** Sends the agent a message, and shows it. */
  askAgent: (message: string) => void;
  showMessage: (messageId: number) => void;
  showSubagent: (toolUseId: string) => void;
}

export function useHomeNavigation({
  featureId,
  layoutFeatureId,
  onAskAgent,
}: Pick<HomeConversation, "featureId" | "layoutFeatureId"> & {
  onAskAgent: (message: string) => void;
}): HomeNavigation {
  const queryClient = useQueryClient();
  return useMemo<HomeNavigation>(() => {
    const show = (tab: TabKind): void =>
      revealOrActivateFeatureTab(layoutFeatureId, tab, "user-link");
    const openGit = (view: GitViewMode): void => {
      openGitView(queryClient, featureId, view);
      show("git");
    };
    // Always in a pane of its own place: only its tab may have to come forward.
    const showAgent = (): void => void activateFeatureTab(layoutFeatureId, "agent");
    const openPr = (prNumber: number | null): void => {
      useViewedPrStore.getState().setViewedPr(featureId, prNumber);
      openGit("pr");
    };
    return {
      showAgent,
      openTab: (tab) => {
        trackPane(featureId, tab);
        show(tab);
      },
      openGit,
      openFileDiff: (view, file) => {
        requestDiffFile(featureId, view, file);
        openGit(view);
      },
      openPr,
      runGit: (action) => {
        // Without its header (one pane of the Agents page), the Git tab is as close as it gets.
        if (!runGitAction(featureId, action)) openPr(null);
      },
      askAgent: onAskAgent,
      openPort: (port) => openFeaturePort(featureId, port),
      showMessage: (messageId) => {
        showAgent();
        requestTranscriptReveal(featureId, { kind: "message", messageId });
      },
      showSubagent: (toolUseId) => {
        showAgent();
        requestTranscriptReveal(featureId, { kind: "subagent", toolUseId });
      },
    };
  }, [featureId, layoutFeatureId, onAskAgent, queryClient]);
}
