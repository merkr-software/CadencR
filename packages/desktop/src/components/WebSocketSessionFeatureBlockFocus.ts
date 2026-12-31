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
  splitsEnabled,
  requestedTab,
  stage,
}: {
  layoutFeatureId: number;
  featureId: number;
  sessionId: string;
  embedded: boolean;
  /** Off, only the focused tab is on screen, whatever panes the stored layout has. */
  splitsEnabled: boolean;
  requestedTab: TabKind | undefined;
  stage: ConversationStage;
}) {
  const isProvisional = stage === "provisional";
  // Primitive slices only: the whole layout state changes on every pane focus
  // and resize, and this block renders the entire workspace.
  const layoutOf = selectFeatureLayout(layoutFeatureId);
  const storedTabId = useFeatureLayoutStore((s) => getFocusedTab(layoutOf(s)) ?? "agent");
  const isShown = (s: ReturnType<typeof useFeatureLayoutStore.getState>, tab: TabKind): boolean =>
    splitsEnabled
      ? isTabVisible(layoutOf(s), tab)
      : (getFocusedTab(layoutOf(s)) ?? "agent") === tab;
  // The two tabs that show the checkout's state.
  const gitStateVisible = useFeatureLayoutStore((s) => isShown(s, "git") || isShown(s, "home"));
  const agentShown = useFeatureLayoutStore((s) => isShown(s, "agent"));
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
    // A pane of the Agents page reads the checkout only for a tab that shows it.
    gitMetadataEnabled: readiness.workEnabled && (!embedded || gitStateVisible),
    agentVisible: agentShown || isProvisional,
  };
}

/**
 * The same tabs, all but the agent's disabled until the first prompt. In a pane
 * of the Agents page, Home's keys hide the pane: its tab does not claim them.
 */
export function useTabsForStage(
  openTabs: FeatureTabs,
  { isProvisional, embedded }: { isProvisional: boolean; embedded: boolean },
): FeatureTabs {
  const { t } = useUiTranslation();
  return useMemo(() => {
    const tabs = embedded
      ? { ...openTabs, home: { ...openTabs.home, shortcutId: undefined } }
      : openTabs;
    if (!isProvisional) return tabs;
    return tabsBeforeFirstPrompt(
      tabs,
      t("conversation.newConversation.tabDisabled", "Available after the first message"),
    );
  }, [embedded, isProvisional, openTabs, t]);
}
