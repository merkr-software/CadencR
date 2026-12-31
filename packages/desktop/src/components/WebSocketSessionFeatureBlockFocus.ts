import { useMemo } from "react";
import type { FeatureTabs } from "@/components/feature-layout/types";
import type { ConversationStage } from "@/hooks/useProvisionalConversation";
import { useRequestedFeatureFocus } from "@/hooks/useRequestedFeatureFocus";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { TabKind } from "@/stores/feature-layout-schema";
import {
  getFocusedTab,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { useNonAgentTabReadiness } from "./WebSocketSessionFeatureBlockSetup";
import { tabsBeforeFirstPrompt } from "./WebSocketSessionFeatureBlockTabs";

/**
 * The tabs the block shows and works for. Until the first prompt, that is the
 * agent alone, whatever a saved layout or a link asks for.
 */
export function useShownTabs({
  layoutFeatureId,
  featureId,
  sessionId,
  embedded,
  requestedTab,
  stage,
}: {
  layoutFeatureId: number;
  featureId: number;
  sessionId: string;
  embedded: boolean;
  requestedTab: TabKind | undefined;
  stage: ConversationStage;
}) {
  const isProvisional = stage === "provisional";
  // Primitive slices only: the whole layout state changes on every pane focus
  // and resize, and this block renders the entire workspace.
  const layoutOf = selectFeatureLayout(layoutFeatureId);
  const storedTabId = useFeatureLayoutStore((s) => getFocusedTab(layoutOf(s)) ?? "agent");
  const gitVisible = useFeatureLayoutStore((s) => isTabVisible(layoutOf(s), "git"));
  const agentShown = useFeatureLayoutStore((s) => isTabVisible(layoutOf(s), "agent"));
  const focusedTabId = isProvisional ? "agent" : storedTabId;
  const requestedFocusTab = isProvisional ? undefined : requestedTab;
  // An embedded view has no saved layout to wait for: it opens on its agent.
  const requestedFocusPending = useRequestedFeatureFocus(
    layoutFeatureId,
    requestedFocusTab,
    !embedded,
  );
  const readiness = useNonAgentTabReadiness({
    embedded,
    featureId,
    focusedTabId,
    requestedFocusTab,
    requestedFocusPending,
    sessionId,
    sideTabsEnabled: stage === "started",
  });
  return {
    focusedTabId,
    requestedFocusTab,
    requestedFocusPending,
    readiness,
    gitVisible,
    agentVisible: agentShown || isProvisional,
  };
}

/** The same tabs, all but the agent's disabled until the first prompt. */
export function useTabsForStage(tabs: FeatureTabs, isProvisional: boolean): FeatureTabs {
  const { t } = useUiTranslation();
  return useMemo(() => {
    if (!isProvisional) return tabs;
    return tabsBeforeFirstPrompt(
      tabs,
      t("conversation.newConversation.tabDisabled", "Available after the first message"),
    );
  }, [isProvisional, t, tabs]);
}
