import { HouseIcon } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureTabs } from "@/components/feature-layout/types";
import type { TabKind } from "@/stores/feature-layout-schema";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { renderHook } from "@/test-utils";
import { useShownTabs, useTabsForStage } from "./WebSocketSessionFeatureBlockFocus";

vi.mock("./WebSocketSessionFeatureBlockSetup", () => ({
  useNonAgentTabReadiness: () => ({ workEnabled: true }),
}));

function shownOn(focused: TabKind, splitsEnabled: boolean) {
  // The agent on the left, Home on the right: the default layout.
  useFeatureLayoutStore.getState().resetToDefault(1);
  activateFeatureTab(1, focused);
  const { agentVisible, gitMetadataEnabled } = renderHook(() =>
    useShownTabs({
      layoutFeatureId: 1,
      featureId: 1,
      sessionId: "ws-feature-1",
      embedded: !splitsEnabled,
      splitsEnabled,
      requestedTab: undefined,
      stage: "started",
    }),
  ).result.current;
  return { agentVisible, gitMetadataEnabled };
}

beforeEach(() => useFeatureLayoutStore.setState({ features: {} }));

describe("useShownTabs", () => {
  it("counts every open pane of a split", () => {
    for (const focused of ["agent", "home"] as const) {
      expect(shownOn(focused, true)).toEqual({ agentVisible: true, gitMetadataEnabled: true });
    }
    expect(shownOn("terminal", true)).toEqual({ agentVisible: false, gitMetadataEnabled: true });
  });

  it("counts the focused tab alone where splits are off, whatever is stored", () => {
    expect(shownOn("agent", false)).toEqual({ agentVisible: true, gitMetadataEnabled: false });
    expect(shownOn("home", false)).toEqual({ agentVisible: false, gitMetadataEnabled: true });
    expect(shownOn("terminal", false)).toEqual({ agentVisible: false, gitMetadataEnabled: false });
  });
});

describe("useTabsForStage", () => {
  const home = { label: "Home", Icon: HouseIcon, shortcutId: "pane-home", content: null } as const;
  const tabs = { agent: home, home } as unknown as FeatureTabs;
  const homeKeys = (embedded: boolean) =>
    renderHook(() => useTabsForStage(tabs, { isProvisional: false, embedded })).result.current.home
      ?.shortcutId;

  it("leaves Home its keys, but in a pane of the Agents page, which they hide", () => {
    expect(homeKeys(false)).toBe("pane-home");
    expect(homeKeys(true)).toBeUndefined();
  });
});
