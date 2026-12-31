import type { ReactNode } from "react";
import { DndContext } from "@dnd-kit/core";
import {
  CodeIcon,
  GitCompareArrowsIcon,
  FileTextIcon,
  GlobeIcon,
  HouseIcon,
  TerminalIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { noteUserLayoutChange } from "@/lib/auto-layout/auto-layout-controller";
import {
  BUILTIN_TAB_KINDS,
  ROOT_LEAF_ID,
  flatLayoutState,
  type LayoutLeaf,
  type TabKind,
} from "@/stores/feature-layout-schema";
import {
  findLeafById,
  getFocusedTab,
  useFeatureLayoutStore,
  useFocusedPaneId,
} from "@/stores/feature-layout-store";
import { makeTabHostKey, useTabHostRegistry } from "@/stores/tab-host-registry";

import { ALL_GRID_EDGES, getLeaves } from "@/stores/feature-layout-tree";
import { TabPane } from "./TabPane";
import type { FeatureTabs, PaneSlot } from "./types";

vi.mock("@/lib/auto-layout/auto-layout-controller", () => ({ noteUserLayoutChange: vi.fn() }));
vi.mock("./AutoLayoutToggle", () => ({ AutoLayoutToggle: (): null => null }));
vi.mock("./LayoutMenu", () => ({
  LayoutMenu: (): null => null,
}));

const FEATURE_ID = 7;
const ROOT_HOST_KEY = makeTabHostKey(FEATURE_ID, ROOT_LEAF_ID);

const leaf: LayoutLeaf = {
  type: "leaf",
  id: ROOT_LEAF_ID,
  tabIds: ["agent", "terminal", "git", "editor", "browser"],
  activeTabId: "agent",
};

const tabs: FeatureTabs = {
  agent: { label: "Agent", Icon: AgentIcon, content: null },
  home: { label: "Home", Icon: HouseIcon, content: null },
  terminal: { label: "Terminal", Icon: TerminalIcon, content: null },
  git: { label: "Git", Icon: GitCompareArrowsIcon, content: null },
  editor: { label: "Editor", Icon: CodeIcon, content: null },
  browser: { label: "Browser", Icon: GlobeIcon, content: null },
  preview: { label: "Preview", Icon: FileTextIcon, content: null },
};

function resetStores(): void {
  vi.mocked(noteUserLayoutChange).mockClear();
  useFeatureLayoutStore.setState({ features: {} });
  useTabHostRegistry.setState({ hosts: {} });
}

describe("TabPane", () => {
  beforeEach(resetStores);

  it("registers and unregisters its content host", () => {
    const view = render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={leaf} tabs={tabs} />
      </DndContext>,
    );

    expect(useTabHostRegistry.getState().hosts[ROOT_HOST_KEY]).toBeInstanceOf(HTMLDivElement);

    view.unmount();

    expect(useTabHostRegistry.getState().hosts[ROOT_HOST_KEY]).toBeUndefined();
  });

  // A scrollbar drawn over the strip took the clicks of its lower half, close
  // buttons included; without one, the wheel is how a mouse reaches the end.
  it("scrolls an overflowing strip with the wheel, without a scrollbar over the tabs", () => {
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={leaf} tabs={tabs} splitsEnabled={false} />
      </DndContext>,
    );
    const strip = screen.getByRole("tablist");
    expect(strip).toHaveClass("[scrollbar-width:none]");

    fireEvent.wheel(strip, { deltaX: 0, deltaY: 40 });
    expect(strip.scrollLeft).toBe(40);
    fireEvent.wheel(strip, { deltaX: 12, deltaY: 40 });
    expect(strip.scrollLeft).toBe(40);
  });

  it("marks the terminal's tab, which takes its color, but not a plugin's in its place", () => {
    const ground = (terminal: FeatureTabs["terminal"]): string | null => {
      const view = render(
        <DndContext>
          <TabPane featureId={FEATURE_ID} leaf={leaf} tabs={{ ...tabs, terminal }} />
        </DndContext>,
      );
      const value = screen.getByRole("tab", { name: "Terminal" }).getAttribute("data-tab-ground");
      view.unmount();
      return value;
    };
    expect(ground(tabs.terminal)).toBe("terminal");
    expect(ground({ label: "Terminal", iconNode: null, content: null })).toBeNull();
  });

  it("puts the root pane's tabs in the phone tab bar, driving the same pane state", () => {
    const onTerminalActivate = vi.fn();
    const { container } = render(
      <DndContext>
        <TabPane
          featureId={FEATURE_ID}
          leaf={leaf}
          tabs={tabs}
          splitsEnabled={false}
          tabPlacement="bottom"
          onTerminalActivate={onTerminalActivate}
        />
      </DndContext>,
    );

    expect(container.querySelector("[data-pane-tab-strip]")).toBeNull();
    expect(container.querySelector("[data-phone-tab-bar-host]")).not.toBeNull();
    const bar = screen.getByRole("tablist", { name: "Conversation tabs" });
    expect(bar.closest("[data-pane-id]")?.lastElementChild).toBe(bar);

    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(onTerminalActivate).toHaveBeenCalledOnce();
    const stored = useFeatureLayoutStore.getState().features[FEATURE_ID];
    expect(stored && findLeafById(stored.splitRoot, ROOT_LEAF_ID)?.activeTabId).toBe("terminal");
  });

  // The phone renders a flat view of the stored layout, which may still hold
  // the desktop's panes (a preloaded conversation hydrates its saved layout).
  // Tapping Terminal used to target the stored root pane, which does not hold
  // it: nothing happened, and any tap in the pane refocused that root.
  it("phone bar opens a tab that the stored layout keeps in another pane", () => {
    const store = useFeatureLayoutStore.getState();
    store.ensureInitialized(FEATURE_ID);
    store.splitTabAt(FEATURE_ID, "terminal", ROOT_LEAF_ID, "right");
    store.setFocusedPane(FEATURE_ID, ROOT_LEAF_ID);
    const onTerminalActivate = vi.fn();
    const { container } = render(
      <DndContext>
        <TabPane
          featureId={FEATURE_ID}
          leaf={leaf}
          tabs={tabs}
          splitsEnabled={false}
          tabPlacement="bottom"
          onTerminalActivate={onTerminalActivate}
        />
      </DndContext>,
    );
    const focusedTab = (): TabKind | null =>
      getFocusedTab(useFeatureLayoutStore.getState().features[FEATURE_ID] ?? flatLayoutState());

    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(focusedTab()).toBe("terminal");
    expect(onTerminalActivate).toHaveBeenCalledOnce();

    const pane = container.querySelector<HTMLElement>("[data-pane-id]");
    if (!pane) throw new Error("pane not rendered");
    // Stored focus now sits on the terminal's pane; the one pane on screen
    // still reads as focused.
    expect(pane.getAttribute("data-pane-focused")).toBe("true");
    fireEvent.pointerDown(pane);
    fireEvent.focus(pane);
    expect(focusedTab()).toBe("terminal");
  });

  it("calls activation handlers when terminal or editor tabs become active", () => {
    const onTerminalActivate = vi.fn();
    const onEditorActivate = vi.fn();
    render(
      <DndContext>
        <TabPane
          featureId={FEATURE_ID}
          leaf={leaf}
          tabs={tabs}
          onTerminalActivate={onTerminalActivate}
          onEditorActivate={onEditorActivate}
        />
      </DndContext>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /terminal/i }));
    expect(onTerminalActivate).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("tab", { name: /editor/i }));
    expect(onEditorActivate).toHaveBeenCalledOnce();
  });

  it("calls activation handlers when the active terminal tab is clicked", () => {
    const onTerminalActivate = vi.fn();
    render(
      <DndContext>
        <TabPane
          featureId={FEATURE_ID}
          leaf={{ ...leaf, activeTabId: "terminal" }}
          tabs={tabs}
          onTerminalActivate={onTerminalActivate}
        />
      </DndContext>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /terminal/i }));

    expect(onTerminalActivate).toHaveBeenCalledOnce();
  });

  it("renders the dock action outside the tab trigger button", () => {
    const splitLeaf: LayoutLeaf = {
      type: "leaf",
      id: "split-pane",
      tabIds: ["terminal"],
      activeTabId: "terminal",
    };
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={splitLeaf} tabs={tabs} />
      </DndContext>,
    );

    const dockButton = screen.getByRole("button", {
      name: "Return Terminal to the root tab strip",
    });
    const terminalTab = screen.getByText("Terminal").closest("button");
    if (!(terminalTab instanceof HTMLElement)) throw new Error("Terminal tab was not rendered");

    expect(dockButton.closest("[data-slot='tabs-trigger']")).toBeNull();
    expect(dockButton).not.toHaveClass("opacity-0");
    expect(terminalTab).toHaveClass("pr-8");
  });

  it("only leaves the active underline visible in the focused pane", () => {
    useFeatureLayoutStore.getState().setState(FEATURE_ID, {
      version: 1,
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { ...leaf, activeTabId: "terminal" },
          { type: "leaf", id: "other", tabIds: ["git"], activeTabId: "git" },
        ],
      },
      focusedPaneId: "other",
      appliedLayoutId: null,
    });
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={{ ...leaf, activeTabId: "terminal" }} tabs={tabs} />
      </DndContext>,
    );

    const terminalTab = screen.getByText("Terminal").closest("button");
    if (!(terminalTab instanceof HTMLElement)) throw new Error("Terminal tab was not rendered");
    expect(terminalTab).toHaveClass("data-[state=active]:after:bg-transparent");
  });

  it("only counts switching to another tab as a manual layout change", () => {
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={leaf} tabs={tabs} />
      </DndContext>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /agent/i }));
    expect(noteUserLayoutChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: /terminal/i }));
    expect(noteUserLayoutChange).toHaveBeenCalledWith(FEATURE_ID);
  });

  it("marks the pane focused when clicking an already-active tab", () => {
    useFeatureLayoutStore.getState().setState(FEATURE_ID, {
      version: 1,
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { ...leaf, activeTabId: "terminal" },
          { type: "leaf", id: "other", tabIds: ["git"], activeTabId: "git" },
        ],
      },
      focusedPaneId: "other",
      appliedLayoutId: null,
    });
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={{ ...leaf, activeTabId: "terminal" }} tabs={tabs} />
      </DndContext>,
    );

    fireEvent.pointerDown(screen.getByRole("tab", { name: /terminal/i }));

    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  it("marks the pane focused when activating an already-active tab by click", () => {
    useFeatureLayoutStore.getState().setState(FEATURE_ID, {
      version: 1,
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { ...leaf, activeTabId: "terminal" },
          { type: "leaf", id: "other", tabIds: ["git"], activeTabId: "git" },
        ],
      },
      focusedPaneId: "other",
      appliedLayoutId: null,
    });
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={{ ...leaf, activeTabId: "terminal" }} tabs={tabs} />
      </DndContext>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /terminal/i }));

    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  it("marks the pane focused when clicking inside tab content", () => {
    useFeatureLayoutStore.getState().setState(FEATURE_ID, {
      version: 1,
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { ...leaf, activeTabId: "terminal" },
          { type: "leaf", id: "other", tabIds: ["git"], activeTabId: "git" },
        ],
      },
      focusedPaneId: "other",
      appliedLayoutId: null,
    });
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={{ ...leaf, activeTabId: "terminal" }} tabs={tabs} />
      </DndContext>,
    );

    const host = useTabHostRegistry.getState().hosts[ROOT_HOST_KEY];
    const contentChild = document.createElement("button");
    contentChild.addEventListener("pointerdown", (event) => event.stopPropagation());
    host.appendChild(contentChild);

    fireEvent.pointerDown(contentChild);

    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  it("marks the pane focused when focus moves inside tab content", () => {
    useFeatureLayoutStore.getState().setState(FEATURE_ID, {
      version: 1,
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { ...leaf, activeTabId: "terminal" },
          { type: "leaf", id: "other", tabIds: ["git"], activeTabId: "git" },
        ],
      },
      focusedPaneId: "other",
      appliedLayoutId: null,
    });
    render(
      <DndContext>
        <TabPane featureId={FEATURE_ID} leaf={{ ...leaf, activeTabId: "terminal" }} tabs={tabs} />
      </DndContext>,
    );

    const host = useTabHostRegistry.getState().hosts[ROOT_HOST_KEY];
    const contentChild = document.createElement("button");
    host.appendChild(contentChild);

    fireEvent.focusIn(contentChild);

    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe(ROOT_LEAF_ID);
  });

  describe("closable (plugin) tabs", () => {
    const GRAPH = "plugin:graph" as const;
    const pluginTabs: FeatureTabs = {
      ...tabs,
      [GRAPH]: {
        label: "Graph",
        iconNode: <svg data-testid="graph-icon" />,
        content: null,
        closable: true,
      },
    };
    const rootWithGraph: LayoutLeaf = { ...leaf, tabIds: [...leaf.tabIds, GRAPH] };

    it("shows a close button in the root pane that removes the tab", () => {
      useFeatureLayoutStore.getState().addTab(FEATURE_ID, GRAPH, { activate: false });
      render(
        <DndContext>
          <TabPane featureId={FEATURE_ID} leaf={rootWithGraph} tabs={pluginTabs} />
        </DndContext>,
      );

      expect(screen.getByTestId("graph-icon")).toBeInTheDocument();
      // Built-ins in the root strip still have no X.
      expect(screen.queryByRole("button", { name: /Return .* to the root tab strip/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Close Agent" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Close Graph" }));

      expect(noteUserLayoutChange).toHaveBeenCalledWith(FEATURE_ID, { structural: true });
      const stored = useFeatureLayoutStore.getState().features[FEATURE_ID];
      expect(
        stored &&
          getLeaves(stored.splitRoot)
            .flatMap((leaf) => leaf.tabIds)
            .sort(),
      ).toEqual([...BUILTIN_TAB_KINDS].sort());
    });

    it("closes rather than docks from a floating pane", () => {
      const floating: LayoutLeaf = { type: "leaf", id: "p", tabIds: [GRAPH], activeTabId: GRAPH };
      render(
        <DndContext>
          <TabPane featureId={FEATURE_ID} leaf={floating} tabs={pluginTabs} />
        </DndContext>,
      );
      expect(screen.getByRole("button", { name: "Close Graph" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Return Graph/ })).toBeNull();
    });

    it("skips tabs that have no definition", () => {
      render(
        <DndContext>
          <TabPane featureId={FEATURE_ID} leaf={rootWithGraph} tabs={tabs} />
        </DndContext>,
      );
      expect(screen.queryByText("Graph")).toBeNull();
      expect(screen.getByText("Agent")).toBeInTheDocument();
    });

    it("renders root strip actions, even with splits off", () => {
      render(
        <DndContext>
          <TabPane
            featureId={FEATURE_ID}
            leaf={leaf}
            tabs={tabs}
            splitsEnabled={false}
            rootStripActions={<button type="button">Add tab</button>}
          />
        </DndContext>,
      );
      expect(screen.getByRole("button", { name: "Add tab" })).toBeInTheDocument();
    });
  });

  it("draws the root pane as a card only in a split, and only when asked to", () => {
    // The root pane is the page's ground: no frame gutter, no radius, no cast.
    // `rootPaneCard` makes it one of a split's cards, never a lone one.
    const rootPane = (
      rootPaneCard: boolean | undefined,
      slot?: PaneSlot,
    ): { frame: Element | null; card: Element | null } => {
      const view = render(
        <DndContext>
          <TabPane
            featureId={FEATURE_ID}
            leaf={leaf}
            tabs={tabs}
            rootPaneCard={rootPaneCard}
            slot={slot}
          />
        </DndContext>,
      );
      const result = {
        frame: view.container.querySelector("[data-pane-frame]"),
        card: view.container.querySelector("[data-pane-root]"),
      };
      view.unmount();
      return result;
    };
    const slot: PaneSlot = {
      orientation: "horizontal",
      index: 0,
      pops: false,
      popCollapsed: false,
      besideRootGround: false,
      slidingPx: null,
      slid: false,
      onFoldedSize: vi.fn(),
      gridEdges: ALL_GRID_EDGES,
    };

    for (const ground of [rootPane(undefined, slot), rootPane(false, slot), rootPane(true)]) {
      expect(ground.frame?.getAttribute("data-pane-frame")).toBe("root");
      expect(ground.frame).toHaveClass("pt-px");
      expect(ground.card).not.toHaveClass("rounded-lg");
      expect(ground.card).not.toHaveClass("border");
    }
    const beside = rootPane(true, slot);
    expect(beside.frame?.getAttribute("data-pane-frame")).toBe("floating");
    expect(beside.frame).toHaveClass("p-1.5");
    expect(beside.card).toHaveClass("rounded-lg");
    expect(beside.card).toHaveClass("border");
  });

  it("marks a floating frame that runs along the grid's top edge", () => {
    const pane: LayoutLeaf = { type: "leaf", id: "side", tabIds: ["git"], activeTabId: "git" };
    const isMarked = (gridTop: boolean): boolean | undefined => {
      const view = render(
        <DndContext>
          <TabPane
            featureId={FEATURE_ID}
            leaf={pane}
            tabs={tabs}
            slot={{
              orientation: "horizontal",
              index: 1,
              pops: false,
              popCollapsed: false,
              besideRootGround: false,
              slidingPx: null,
              slid: false,
              onFoldedSize: vi.fn(),
              gridEdges: { ...ALL_GRID_EDGES, top: gridTop },
            }}
          />
        </DndContext>,
      );
      const el = view.container.querySelector('[data-pane-frame="floating"]');
      const marked = el?.hasAttribute("data-grid-top");
      view.unmount();
      return marked;
    };
    expect(isMarked(true)).toBe(true);
    expect(isMarked(false)).toBe(false);
  });

  describe("pop pane", () => {
    const popLeaf: LayoutLeaf = {
      type: "leaf",
      id: "term",
      tabIds: ["terminal"],
      activeTabId: "terminal",
      pop: true,
    };
    const slot = {
      orientation: "vertical",
      index: 1,
      gridEdges: { ...ALL_GRID_EDGES, top: false },
    } as const;

    it("folds to its own tab strip, whose tab opens the pane", () => {
      const onTerminalActivate = vi.fn();
      const onFoldedSize = vi.fn();
      render(
        <DndContext>
          <TabPane
            featureId={FEATURE_ID}
            leaf={popLeaf}
            tabs={tabs}
            slot={{
              ...slot,
              pops: true,
              popCollapsed: true,
              besideRootGround: true,
              slidingPx: null,
              slid: false,
              onFoldedSize,
            }}
            onTerminalActivate={onTerminalActivate}
          />
        </DndContext>,
      );

      // The content host stays registered (tab state survives) but hidden.
      const host = useTabHostRegistry.getState().hosts[makeTabHostKey(FEATURE_ID, "term")];
      expect(host?.parentElement).toHaveClass("hidden");
      expect(onFoldedSize).toHaveBeenCalled();
      const frame = host?.closest("[data-pane-frame]");
      expect(frame).toHaveAttribute("data-pop-header", "bar");
      expect(frame).toHaveAttribute("data-root-ground", "true");

      fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
      expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe("term");
      expect(onTerminalActivate).toHaveBeenCalledOnce();
    });

    it("folds to a rail of tab icons on a side edge, opened by a click on one", () => {
      const sideLeaf: LayoutLeaf = { ...popLeaf, tabIds: ["git", "editor"], activeTabId: "git" };
      useFeatureLayoutStore.getState().setState(FEATURE_ID, {
        version: 1,
        splitRoot: {
          type: "split",
          orientation: "horizontal",
          children: [{ ...leaf, tabIds: ["agent"] }, sideLeaf],
        },
        focusedPaneId: ROOT_LEAF_ID,
        appliedLayoutId: null,
      });
      // Folded while unfocused, as `SplitTreeRenderer` slots it: opening it
      // swaps the rail for the pane's strip.
      function SidePane(): ReactNode {
        const focused = useFocusedPaneId(FEATURE_ID) === "term";
        const pane = useFeatureLayoutStore((s) =>
          findLeafById(s.features[FEATURE_ID]!.splitRoot, "term"),
        );
        return (
          <TabPane
            featureId={FEATURE_ID}
            leaf={pane!}
            tabs={tabs}
            slot={{
              orientation: "horizontal",
              index: 1,
              pops: true,
              popCollapsed: !focused,
              besideRootGround: false,
              slidingPx: null,
              slid: false,
              onFoldedSize: vi.fn(),
              gridEdges: ALL_GRID_EDGES,
            }}
          />
        );
      }
      render(
        <DndContext>
          <SidePane />
        </DndContext>,
      );

      // The press alone keeps the rail in place, so the click lands on its button.
      const showEditor = screen.getByRole("button", { name: "Show Editor" });
      fireEvent.pointerDown(showEditor);
      fireEvent.focus(showEditor);
      expect(useFeatureLayoutStore.getState().features[FEATURE_ID]?.focusedPaneId).toBe(
        ROOT_LEAF_ID,
      );
      fireEvent.click(showEditor);

      const state = useFeatureLayoutStore.getState().features[FEATURE_ID]!;
      expect(state.focusedPaneId).toBe("term");
      expect(findLeafById(state.splitRoot, "term")?.activeTabId).toBe("editor");
      expect(screen.queryByRole("button", { name: "Show Editor" })).toBeNull();
    });

    it("toggles the pane's pop flag from its strip", () => {
      useFeatureLayoutStore.getState().setState(FEATURE_ID, {
        version: 1,
        splitRoot: {
          type: "split",
          orientation: "vertical",
          children: [{ ...leaf, tabIds: ["agent"] }, popLeaf],
        },
        focusedPaneId: "term",
        appliedLayoutId: null,
      });
      render(
        <DndContext>
          <TabPane
            featureId={FEATURE_ID}
            leaf={popLeaf}
            tabs={tabs}
            slot={{
              ...slot,
              pops: true,
              popCollapsed: false,
              besideRootGround: false,
              slidingPx: null,
              slid: false,
              onFoldedSize: vi.fn(),
            }}
          />
        </DndContext>,
      );

      const toggle = screen.getByRole("button", { name: "Pop pane" });
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(toggle);

      const root = useFeatureLayoutStore.getState().features[FEATURE_ID]?.splitRoot;
      expect(root?.type === "split" ? root.children[1] : null).not.toHaveProperty("pop");
    });
  });
});
