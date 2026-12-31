import { beforeEach, describe, expect, it } from "vitest";

import { ROOT_LEAF_ID } from "@/stores/feature-layout-schema";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";

import { getFocusedTabForFeature, getTabToKeep } from "./feature-focus-handoff";

describe("getFocusedTabForFeature", () => {
  beforeEach(() => {
    useFeatureLayoutStore.setState({ features: {} });
  });

  it("returns undefined when the feature layout has not hydrated", () => {
    expect(getFocusedTabForFeature(7)).toBeUndefined();
  });

  it("returns the focused tab from hydrated layout state", () => {
    useFeatureLayoutStore.getState().setState(7, {
      version: 1,
      splitRoot: {
        type: "leaf",
        id: ROOT_LEAF_ID,
        tabIds: ["agent", "terminal", "git", "editor"],
        activeTabId: "git",
      },
      focusedPaneId: ROOT_LEAF_ID,
      appliedLayoutId: null,
    });

    expect(getFocusedTabForFeature(7)).toBe("git");
  });
});

describe("getTabToKeep", () => {
  beforeEach(() => {
    useFeatureLayoutStore.setState({ features: {} });
  });

  it.each([
    ["git", "git"],
    ["home", "agent"],
  ] as const)("leaving from %s opens the next conversation on %s", (focused, kept) => {
    activateFeatureTab(7, focused);
    expect(getTabToKeep(7, 8)).toBe(kept);
  });

  it("stays on Home when the conversation is the one already open", () => {
    activateFeatureTab(7, "home");
    expect(getTabToKeep(7, 7)).toBe("home");
  });

  it("asks for nothing when no layout is known", () => {
    expect(getTabToKeep(7, 8)).toBeUndefined();
    expect(getTabToKeep(null, 8)).toBeUndefined();
  });
});
