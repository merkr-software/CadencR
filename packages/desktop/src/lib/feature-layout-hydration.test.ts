import { describe, expect, it } from "vitest";
import type { FeatureLayout } from "@/api/generated";
import {
  LAYOUT_STATE_KEY,
  ROOT_LEAF_ID,
  serializeCurrentLayoutState,
  type FeatureLayoutState,
  type LayoutNode,
} from "@/stores/feature-layout-schema";
import { getLeaves, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { hydrateFeatureLayout } from "./feature-layout-hydration";

const FEATURE = 7;

/** One pane, as v0.18 saved it after any click on a tab: Home did not exist. */
const SINGLE_PANE: LayoutNode = {
  type: "leaf",
  id: ROOT_LEAF_ID,
  tabIds: ["agent", "terminal", "plugin:board", "git", "editor", "browser", "preview"],
  activeTabId: "git",
};

function saved(state: Partial<FeatureLayoutState> = {}): string {
  return JSON.stringify({
    version: 1,
    splitRoot: SINGLE_PANE,
    focusedPaneId: ROOT_LEAF_ID,
    appliedLayoutId: null,
    ...state,
  });
}

function opened(
  value: string | null,
  layouts: Partial<FeatureLayout>[] | null = [],
): FeatureLayoutState {
  useFeatureLayoutStore.setState({ features: {} });
  const settings = value === null ? [] : [{ key: LAYOUT_STATE_KEY, value }];
  hydrateFeatureLayout(FEATURE, settings, (layouts ?? undefined) as FeatureLayout[] | undefined);
  return useFeatureLayoutStore.getState().features[FEATURE]!;
}

const panes = (state: FeatureLayoutState) => getLeaves(state.splitRoot).map((leaf) => leaf.tabIds);

describe("hydrateFeatureLayout", () => {
  it("opens a conversation without a saved layout on the agent, with Home on 30%", () => {
    const state = opened(null);
    expect(state.splitRoot).toMatchObject({ orientation: "horizontal", sizes: [70, 30] });
    expect(panes(state)[1]).toEqual(["home"]);
  });

  it("moves a single pane saved before Home to the default layout, as the user left it", () => {
    const state = opened(saved({ autoShares: { browser: 55 } }));
    expect(state.splitRoot).toMatchObject({
      orientation: "horizontal",
      sizes: [70, 30],
      children: [SINGLE_PANE, { tabIds: ["home"], activeTabId: "home" }],
    });
    expect(state).toMatchObject({ focusedPaneId: ROOT_LEAF_ID, autoShares: { browser: 55 } });
  });

  it("keeps a single pane the user made since, Home among its tabs", () => {
    opened(saved());
    useFeatureLayoutStore.getState().dockTab(FEATURE, "home");
    const docked = useFeatureLayoutStore.getState().features[FEATURE]!;
    expect(docked.splitRoot.type).toBe("leaf");

    expect(opened(serializeCurrentLayoutState(docked)).splitRoot).toEqual(docked.splitRoot);
  });

  it("keeps the splits the user made before Home, which joins the root pane's tabs", () => {
    const splitRoot: LayoutNode = {
      type: "split",
      orientation: "vertical",
      sizes: [45, 55],
      children: [
        { type: "leaf", id: ROOT_LEAF_ID, tabIds: ["agent", "git"], activeTabId: "agent" },
        { type: "leaf", id: "side", tabIds: ["terminal"], activeTabId: "terminal" },
      ],
    };
    const state = opened(saved({ splitRoot }));
    expect(state.splitRoot).toMatchObject({ orientation: "vertical", sizes: [45, 55] });
    expect(panes(state)).toEqual([
      ["agent", "git", "home", "editor", "browser", "preview"],
      ["terminal"],
    ]);
  });

  it("keeps a single pane that is a layout the user named", () => {
    const named = { id: 12, name: "Solo", config: saved(), is_default: true };
    expect(opened(null, [named]).splitRoot.type).toBe("leaf");
    expect(opened(saved({ appliedLayoutId: 12 }), [named]).splitRoot.type).toBe("leaf");
  });

  it("keeps a single pane when the user's default is a layout of their own", () => {
    const own = { id: 12, name: "Mine", config: saved(), is_default: true };
    expect(opened(saved(), [own]).splitRoot.type).toBe("leaf");
    expect(opened(saved(), [{ ...own, is_default: false }]).splitRoot.type).toBe("split");
    // Not read: there may be one.
    expect(opened(saved(), null).splitRoot.type).toBe("leaf");
  });
});
