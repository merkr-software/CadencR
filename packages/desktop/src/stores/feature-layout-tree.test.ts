import { describe, expect, it } from "vitest";

import {
  BUILTIN_TAB_KINDS,
  flatLayoutState,
  type FeatureLayoutState,
  type LayoutLeaf,
  type LayoutNode,
  type SplitOrientation,
} from "./feature-layout-schema";
import {
  getPluginTabs,
  getEdgeLeafIds,
  getRowLeafIds,
  ALL_GRID_EDGES,
  childGridEdges,
  restrictLayoutToTabs,
  storedSplitPath,
} from "./feature-layout-tree";

const ALL_BUILTINS = new Set<string>(BUILTIN_TAB_KINDS);

function splitWithPlugins(): FeatureLayoutState {
  return {
    ...flatLayoutState(),
    focusedPaneId: "p",
    splitRoot: {
      type: "split",
      orientation: "horizontal",
      sizes: [60, 40],
      children: [
        {
          type: "leaf",
          id: "root",
          tabIds: [...BUILTIN_TAB_KINDS, "plugin:graph"],
          activeTabId: "plugin:graph",
        },
        { type: "leaf", id: "p", tabIds: ["plugin:board"], activeTabId: "plugin:board" },
      ],
    },
  };
}

describe("restrictLayoutToTabs", () => {
  it("returns the very same state when every placed tab is available", () => {
    const state = flatLayoutState();
    expect(restrictLayoutToTabs(state, ALL_BUILTINS)).toBe(state);

    const withPlugins = splitWithPlugins();
    const available = new Set([...ALL_BUILTINS, "plugin:graph", "plugin:board", "plugin:extra"]);
    expect(restrictLayoutToTabs(withPlugins, available)).toBe(withPlugins);
  });

  it("hides unavailable tabs, fixes active tabs and collapses emptied panes", () => {
    const state = splitWithPlugins();
    const view = restrictLayoutToTabs(state, ALL_BUILTINS);
    expect(view.splitRoot).toEqual({
      type: "leaf",
      id: "root",
      tabIds: [...BUILTIN_TAB_KINDS],
      activeTabId: "agent",
    });
    expect(view.focusedPaneId).toBeNull();
    // The stored layout is untouched: re-enabling brings the tabs back in place.
    expect(getPluginTabs(state.splitRoot)).toEqual(["plugin:graph", "plugin:board"]);
  });

  it("shares untouched subtrees", () => {
    const state = splitWithPlugins();
    const view = restrictLayoutToTabs(state, new Set([...ALL_BUILTINS, "plugin:board"]));
    if (view.splitRoot.type !== "split" || state.splitRoot.type !== "split") {
      throw new Error("expected a split");
    }
    expect(view.splitRoot.sizes).toEqual([60, 40]);
    expect(view.splitRoot.children[1]).toBe(state.splitRoot.children[1]);
    expect(view.splitRoot.children[0]).toMatchObject({ activeTabId: "agent" });
    expect(view.focusedPaneId).toBe("p");
  });

  it("maps a split that moved up in the view to its stored path", () => {
    // root | (plugin-only pane over terminal pane): hiding the plugin collapses
    // the root split, so the inner split renders at [] but is stored at [1].
    const state: FeatureLayoutState = {
      ...flatLayoutState(),
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { type: "leaf", id: "p", tabIds: ["plugin:graph"], activeTabId: "plugin:graph" },
          {
            type: "split",
            orientation: "vertical",
            children: [
              { type: "leaf", id: "root", tabIds: ["agent"], activeTabId: "agent" },
              { type: "leaf", id: "t", tabIds: ["terminal"], activeTabId: "terminal" },
            ],
          },
        ],
      },
    };
    const view = restrictLayoutToTabs(state, ALL_BUILTINS);
    if (view.splitRoot.type !== "split") throw new Error("expected the inner split");
    expect(view.splitRoot.orientation).toBe("vertical");
    expect(storedSplitPath(view.splitRoot, [])).toEqual([1]);
  });
});

describe("grid edges and rows", () => {
  const leaf = (id: string): LayoutLeaf => ({
    type: "leaf",
    id,
    tabIds: ["agent"],
    activeTabId: "agent",
  });
  const split = (orientation: SplitOrientation, a: LayoutNode, b: LayoutNode): LayoutNode => ({
    type: "split",
    orientation,
    children: [a, b],
  });

  it("is the lone pane of an unsplit grid", () => {
    expect(getEdgeLeafIds(leaf("root"), "top")).toEqual(["root"]);
  });

  it("takes both sides of a side-by-side split and only the upper pane of a stack", () => {
    expect(getEdgeLeafIds(split("horizontal", leaf("root"), leaf("a")), "top")).toEqual([
      "root",
      "a",
    ]);
    expect(getEdgeLeafIds(split("vertical", leaf("root"), leaf("a")), "top")).toEqual(["root"]);
    expect(getEdgeLeafIds(split("vertical", leaf("a"), leaf("root")), "top")).toEqual(["a"]);
  });

  it("follows nested splits left to right", () => {
    const tree = split(
      "horizontal",
      split("vertical", leaf("root"), leaf("a")),
      split("horizontal", leaf("b"), split("vertical", leaf("c"), leaf("d"))),
    );
    expect(getEdgeLeafIds(tree, "top")).toEqual(["root", "b", "c"]);
  });

  it("reads the other edges the same way", () => {
    const row = split("horizontal", leaf("root"), leaf("a"));
    const tree = split("vertical", row, leaf("b"));
    expect(getEdgeLeafIds(row, "right")).toEqual(["a"]);
    expect(getEdgeLeafIds(row, "bottom")).toEqual(["root", "a"]);
    expect(getEdgeLeafIds(tree, "left")).toEqual(["root", "b"]);
    expect(getEdgeLeafIds(tree, "bottom")).toEqual(["b"]);
  });

  it("finds the panes that line up with a pane, in any row of the grid", () => {
    const beside = split("horizontal", leaf("root"), leaf("a"));
    expect(getRowLeafIds(leaf("root"), "root")).toEqual(["root"]);
    expect(getRowLeafIds(beside, "root")).toEqual(["root", "a"]);
    expect(getRowLeafIds(split("vertical", leaf("b"), beside), "root")).toEqual(["root", "a"]);
    // Under another pane of its column, it lines up with nothing beside it.
    const under = split("vertical", leaf("b"), leaf("root"));
    expect(getRowLeafIds(under, "root")).toEqual(["root"]);
    expect(getRowLeafIds(split("horizontal", leaf("a"), under), "root")).toEqual(["root"]);
  });
});

describe("childGridEdges", () => {
  it("takes from each side of a split the edge that faces the other", () => {
    expect(childGridEdges(ALL_GRID_EDGES, "horizontal", 0)).toEqual({
      ...ALL_GRID_EDGES,
      right: false,
    });
    const lowerRight = childGridEdges(
      childGridEdges(ALL_GRID_EDGES, "horizontal", 1),
      "vertical",
      1,
    );
    expect(lowerRight).toEqual({ top: false, right: true, bottom: true, left: false });
  });
});
