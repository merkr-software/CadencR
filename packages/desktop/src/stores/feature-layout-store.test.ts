import { beforeEach, describe, expect, it } from "vitest";
import {
  activateFeatureTab,
  findHostFor,
  findLeafById,
  findPaneContaining,
  getFocusedTab,
  getLeaves,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "./feature-layout-store";
import { BUILTIN_TAB_KINDS, flatLayoutState, ROOT_LEAF_ID } from "./feature-layout-schema";

const FEATURE = 42;

/** From a single pane, unless a test is about the default layout. */
function reset(): void {
  useFeatureLayoutStore.setState({ features: { [FEATURE]: flatLayoutState() } });
}

function getState() {
  return selectFeatureLayout(FEATURE)(useFeatureLayoutStore.getState());
}

describe("feature-layout-store", () => {
  beforeEach(reset);

  it("starts on the agent, with Home beside it and the other tabs behind it", () => {
    useFeatureLayoutStore.setState({ features: {} });
    const state = useFeatureLayoutStore.getState().ensureInitialized(FEATURE);
    expect(getLeaves(state.splitRoot)).toMatchObject([
      {
        id: ROOT_LEAF_ID,
        tabIds: ["agent", "terminal", "git", "editor", "browser", "preview"],
        activeTabId: "agent",
      },
      { tabIds: ["home"], activeTabId: "home" },
    ]);
    expect(state.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  it("splitTabAt extracts a tab into a new sibling pane", () => {
    useFeatureLayoutStore.getState().splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const state = getState();
    expect(state.splitRoot.type).toBe("split");
    const leaves = getLeaves(state.splitRoot);
    expect(leaves).toHaveLength(2);
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toEqual(["agent", "home", "git", "editor", "browser", "preview"]);
    const newLeaf = leaves.find((l) => l.id !== ROOT_LEAF_ID);
    expect(newLeaf?.tabIds).toEqual(["terminal"]);
  });

  it("two splitTabAt calls produce a deeper split", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const firstNonRoot = getLeaves(getState().splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;
    store.splitTabAt(FEATURE, "git", firstNonRoot.id, "bottom");
    const state = getState();
    expect(getLeaves(state.splitRoot)).toHaveLength(3);
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toEqual(["agent", "home", "editor", "browser", "preview"]);
  });

  it("dockTab returns a tab to the root pane and collapses empty source", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    store.dockTab(FEATURE, "terminal");
    const state = getState();
    expect(state.splitRoot.type).toBe("leaf"); // back to flat
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toContain("terminal");
  });

  it("dockTab keeps the root's main tab active and focused", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    store.splitTabAt(FEATURE, "git", ROOT_LEAF_ID, "bottom");
    expect(getState().focusedPaneId).not.toBe(ROOT_LEAF_ID);
    store.dockTab(FEATURE, "terminal");
    const state = getState();
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds.at(-1)).toBe("terminal");
    expect(root?.activeTabId).toBe("agent");
    expect(state.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  it("dockTab activates the tab when the root strip was empty", () => {
    const store = useFeatureLayoutStore.getState();
    for (const tab of BUILTIN_TAB_KINDS) {
      store.splitTabAt(FEATURE, tab, ROOT_LEAF_ID, "right");
    }
    store.dockTab(FEATURE, "terminal");
    const root = findLeafById(getState().splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toEqual(["terminal"]);
    expect(root?.activeTabId).toBe("terminal");
  });

  it("root leaf survives even when emptied", () => {
    const store = useFeatureLayoutStore.getState();
    for (const tab of BUILTIN_TAB_KINDS) {
      store.splitTabAt(FEATURE, tab, ROOT_LEAF_ID, "right");
    }
    const state = getState();
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root).not.toBeNull();
    expect(root?.tabIds).toEqual([]);
  });

  it("moveTabToPane co-locates two tabs in one pane", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const newLeaf = getLeaves(getState().splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;
    store.moveTabToPane(FEATURE, "git", newLeaf.id);
    const state = getState();
    const pane = findPaneContaining(state.splitRoot, "git");
    expect(pane).not.toBeNull();
    expect(pane!.tabIds).toEqual(["terminal", "git"]);
    expect(pane!.activeTabId).toBe("git");
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toEqual(["agent", "home", "editor", "browser", "preview"]);
  });

  it("setPaneActiveTab only switches when the tab lives in the pane", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "git");
    const state = getState();
    const root = findLeafById(state.splitRoot, ROOT_LEAF_ID);
    expect(root?.activeTabId).toBe("git");
    // setting a tab not in the pane is a no-op
    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "terminal");
    const root2 = findLeafById(getState().splitRoot, ROOT_LEAF_ID);
    expect(root2?.activeTabId).toBe("git");
  });

  it("setSplitSizes persists sizes onto the matching split node", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    store.setSplitSizes(FEATURE, [], [70, 30]);
    const state = getState();
    expect(state.splitRoot.type).toBe("split");
    if (state.splitRoot.type === "split") {
      expect(state.splitRoot.sizes).toEqual([70, 30]);
    }
  });

  it("findHostFor reports the pane id holding the tab", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const state = getState();
    expect(findHostFor(state, "agent")).toBe(ROOT_LEAF_ID);
    const newLeaf = getLeaves(state.splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;
    expect(findHostFor(state, "terminal")).toBe(newLeaf.id);
  });

  it("isTabVisible matches the host's active tab", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const newLeaf = getLeaves(getState().splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;
    store.moveTabToPane(FEATURE, "git", newLeaf.id);
    const state = getState();
    expect(isTabVisible(state, "git")).toBe(true);
    expect(isTabVisible(state, "terminal")).toBe(false);
    expect(isTabVisible(state, "agent")).toBe(true);
  });

  it("resetToDefault puts Home beside the agent and the rest behind it", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    store.resetToDefault(FEATURE);
    const panes = getLeaves(getState().splitRoot).map((leaf) => [leaf.activeTabId, leaf.tabIds]);
    expect(panes).toEqual([
      ["agent", ["agent", "terminal", "git", "editor", "browser", "preview"]],
      ["home", ["home"]],
    ]);
  });

  it("resetToDefault keeps auto layout's size memory", () => {
    const store = useFeatureLayoutStore.getState();
    store.setState(FEATURE, { ...flatLayoutState(), autoShares: { browser: 35 } });
    store.splitTabAt(FEATURE, "browser", ROOT_LEAF_ID, "right");
    store.resetToDefault(FEATURE);
    expect(getState().autoShares).toEqual({ browser: 35 });
  });

  it("setFocusedPane is a no-op when the pane is already focused", () => {
    const store = useFeatureLayoutStore.getState();
    store.setFocusedPane(FEATURE, ROOT_LEAF_ID);
    const before = getState();
    store.setFocusedPane(FEATURE, ROOT_LEAF_ID);
    const after = getState();
    // Same reference proves the store skipped the rebuild — selectors won't fire.
    expect(after).toBe(before);
  });

  it("setPaneActiveTab is a no-op when the tab is already active and pane focused", () => {
    const store = useFeatureLayoutStore.getState();
    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "terminal");
    const before = getState();
    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "terminal");
    const after = getState();
    expect(after).toBe(before);
  });

  it("setPaneActiveTab still fires when only focus changes", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const newLeaf = getLeaves(getState().splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;
    // newLeaf is now focused because splitTabAt sets focus to the new pane.
    // Invoking setPaneActiveTab on the root with its existing active tab must
    // still update focusedPaneId to root, even though splitRoot is unchanged.
    const before = getState();
    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "agent");
    const after = getState();
    expect(after).not.toBe(before);
    expect(after.focusedPaneId).toBe(ROOT_LEAF_ID);
    expect(after.splitRoot).toBe(before.splitRoot);
    expect(newLeaf.id).not.toBe(ROOT_LEAF_ID);
  });

  it("getFocusedTab returns the active tab from the focused pane", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
    const newLeaf = getLeaves(getState().splitRoot).find((l) => l.id !== ROOT_LEAF_ID)!;

    expect(getFocusedTab(getState())).toBe("terminal");

    store.setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "agent");
    expect(getFocusedTab(getState())).toBe("agent");
    expect(newLeaf.id).not.toBe(ROOT_LEAF_ID);
  });

  it("activateFeatureTab works for an unhydrated feature by falling back to the default layout", () => {
    useFeatureLayoutStore.setState({ features: {} });
    // Regression test: the unified agent view skips layout hydration for its
    // embedded cards, so `features[featureId]` is missing when the hotkey
    // fires. The helper must still locate the tab and update state.
    expect(useFeatureLayoutStore.getState().features[FEATURE]).toBeUndefined();
    expect(activateFeatureTab(FEATURE, "terminal")).toBe(true);
    const layout = getState();
    expect(findLeafById(layout.splitRoot, ROOT_LEAF_ID)?.activeTabId).toBe("terminal");
  });

  it("activateFeatureTab leaves an unhydrated feature to its saved layout when it changes nothing", () => {
    useFeatureLayoutStore.setState({ features: {} });
    expect(activateFeatureTab(FEATURE, "agent")).toBe(true);
    expect(useFeatureLayoutStore.getState().features[FEATURE]).toBeUndefined();
  });

  it("activateFeatureTab switches the active tab for a hydrated feature", () => {
    const store = useFeatureLayoutStore.getState();
    store.splitTabAt(FEATURE, "git", ROOT_LEAF_ID, "right");
    expect(activateFeatureTab(FEATURE, "git")).toBe(true);
    const gitLeaf = getLeaves(getState().splitRoot).find((l) => l.tabIds.includes("git"))!;
    expect(gitLeaf.activeTabId).toBe("git");
  });

  describe("addTab / removeTab", () => {
    const GRAPH = "plugin:graph" as const;

    function store() {
      return useFeatureLayoutStore.getState();
    }

    it("appends a new tab to the focused pane and activates it", () => {
      store().splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
      const pane = findPaneContaining(getState().splitRoot, "terminal");
      store().addTab(FEATURE, GRAPH);
      const state = getState();
      const host = findPaneContaining(state.splitRoot, GRAPH);
      expect(host?.id).toBe(pane?.id);
      expect(host?.tabIds).toEqual(["terminal", GRAPH]);
      expect(host?.activeTabId).toBe(GRAPH);
      expect(state.focusedPaneId).toBe(pane?.id);
    });

    it("honors an existing paneId and falls back to root when it is unknown", () => {
      store().splitTabAt(FEATURE, "terminal", ROOT_LEAF_ID, "right");
      store().addTab(FEATURE, GRAPH, { paneId: ROOT_LEAF_ID });
      expect(findHostFor(getState(), GRAPH)).toBe(ROOT_LEAF_ID);

      reset();
      store().addTab(FEATURE, GRAPH, { paneId: "missing" });
      expect(findHostFor(getState(), GRAPH)).toBe(ROOT_LEAF_ID);
    });

    it("can place without activating", () => {
      store().addTab(FEATURE, GRAPH, { activate: false });
      const root = findLeafById(getState().splitRoot, ROOT_LEAF_ID);
      expect(root?.tabIds.at(-1)).toBe(GRAPH);
      expect(root?.activeTabId).toBe("agent");
    });

    it("only activates a tab that is already placed, without duplicating it", () => {
      store().addTab(FEATURE, GRAPH);
      store().splitTabAt(FEATURE, GRAPH, ROOT_LEAF_ID, "bottom");
      const hostId = findHostFor(getState(), GRAPH);
      store().setPaneActiveTab(FEATURE, ROOT_LEAF_ID, "git");

      store().addTab(FEATURE, GRAPH, { paneId: ROOT_LEAF_ID });
      const state = getState();
      // The built-ins plus the graph, once.
      expect(getLeaves(state.splitRoot).flatMap((l) => l.tabIds)).toHaveLength(
        BUILTIN_TAB_KINDS.length + 1,
      );
      expect(findHostFor(state, GRAPH)).toBe(hostId);
      expect(state.focusedPaneId).toBe(hostId);
      expect(isTabVisible(state, GRAPH)).toBe(true);

      const before = useFeatureLayoutStore.getState().features;
      store().addTab(FEATURE, GRAPH);
      // Already active and focused: no-op keeps the features map identity.
      expect(useFeatureLayoutStore.getState().features).toBe(before);
    });

    it("removes a plugin tab, collapsing its pane, and ignores built-ins", () => {
      store().addTab(FEATURE, GRAPH);
      store().splitTabAt(FEATURE, GRAPH, ROOT_LEAF_ID, "right");
      store().removeTab(FEATURE, GRAPH);
      const state = getState();
      expect(state.splitRoot).toMatchObject({ type: "leaf", id: ROOT_LEAF_ID });
      expect(findHostFor(state, GRAPH)).toBeNull();
      expect(state.focusedPaneId).toBe(ROOT_LEAF_ID);

      const before = useFeatureLayoutStore.getState().features;
      store().removeTab(FEATURE, "terminal");
      store().removeTab(FEATURE, GRAPH);
      expect(useFeatureLayoutStore.getState().features).toBe(before);
    });
  });
});
