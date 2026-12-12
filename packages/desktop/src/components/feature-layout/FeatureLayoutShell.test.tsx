import type { ReactElement } from "react";
import {
  CodeIcon,
  GitCompareArrowsIcon,
  FileTextIcon,
  GlobeIcon,
  TerminalIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

import {
  ROOT_LEAF_ID,
  flatLayoutState,
  type FeatureLayoutState,
} from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { useLayoutFullscreenStore } from "@/stores/layout-fullscreen-store";

import { FeatureLayoutShell } from "./FeatureLayoutShell";
import type { FeatureTabs } from "./types";

const seenLayoutStates: Array<FeatureLayoutState | undefined> = [];

vi.mock("./TabContentRegistry", () => ({
  TabContentRegistry: ({ layoutState }: { layoutState?: FeatureLayoutState }): null => {
    seenLayoutStates.push(layoutState);
    return null;
  },
}));
vi.mock("./SplitTreeRenderer", () => ({ SplitTreeRenderer: (): null => null }));
vi.mock("./LayoutShortcutBindings", () => ({ LayoutShortcutBindings: (): null => null }));
vi.mock("@/hooks/useFeatureLayoutHydration", () => ({ useFeatureLayoutHydration: (): void => {} }));
vi.mock("@/hooks/useFeatureLayoutPersistence", () => ({
  useFeatureLayoutPersistence: (): void => {},
}));
vi.mock("@/hooks/useFeatureLayoutHotkeys", () => ({ useFeatureLayoutHotkeys: (): void => {} }));
vi.mock("@/lib/auto-layout/useAutoLayoutTarget", () => ({ useAutoLayoutTarget: (): void => {} }));

const FEATURE_ID = 11;

const tabs: FeatureTabs = {
  agent: { label: "Agent", Icon: AgentIcon, content: null },
  terminal: { label: "Terminal", Icon: TerminalIcon, content: null },
  git: { label: "Git", Icon: GitCompareArrowsIcon, content: null },
  editor: { label: "Editor", Icon: CodeIcon, content: null },
  browser: { label: "Browser", Icon: GlobeIcon, content: null },
  preview: { label: "Preview", Icon: FileTextIcon, content: null },
};

describe("FeatureLayoutShell", () => {
  beforeEach(() => {
    seenLayoutStates.length = 0;
    useLayoutFullscreenStore.setState({ active: false });
    useFeatureLayoutStore.setState({ features: { [FEATURE_ID]: flatLayoutState() } });
  });

  // Regression guard for the mobile "Maximum update depth exceeded" (#185)
  // crash: with splits off we substitute a flat layout, and an unmemoized
  // substitution handed `TabContentRegistry` a new object every render, which
  // re-armed its `setVisitedTabs` effect and left a Default-lane update pending
  // at the tail of nearly every commit. Nothing about this invariant is
  // type-checked, so it needs a test.
  it("keeps the substituted flat layout referentially stable across re-renders", () => {
    // A fresh element each time, so React actually re-renders the shell —
    // re-passing the identical element lets it bail out and proves nothing.
    const shell = (): ReactElement => (
      <FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} splitsEnabled={false} />
    );
    const view = render(shell());
    view.rerender(shell());
    view.rerender(shell());

    expect(seenLayoutStates.length).toBeGreaterThanOrEqual(3);
    const [first, ...rest] = seenLayoutStates;
    expect(first).toBeDefined();
    for (const seen of rest) expect(seen).toBe(first);
  });

  it("passes the stored layout straight through when splits are enabled", () => {
    const shell = (): ReactElement => <FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} />;
    const view = render(shell());
    view.rerender(shell());

    const stored = useFeatureLayoutStore.getState().features[FEATURE_ID];
    expect(seenLayoutStates.length).toBeGreaterThanOrEqual(2);
    for (const seen of seenLayoutStates) expect(seen).toBe(stored);
  });

  it("re-derives the flat layout when the focused tab changes", () => {
    render(<FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} splitsEnabled={false} />);
    const before = seenLayoutStates.at(-1);

    act(() => {
      useFeatureLayoutStore.getState().setPaneActiveTab(FEATURE_ID, ROOT_LEAF_ID, "terminal");
    });

    const after = seenLayoutStates.at(-1);
    expect(after).not.toBe(before);
    expect(after?.splitRoot).toMatchObject({ type: "leaf", activeTabId: "terminal" });
  });

  it("hides placed tabs that have no definition, stably and without touching the store", () => {
    const stored = flatLayoutState("plugin:graph", ["plugin:graph"]);
    useFeatureLayoutStore.setState({ features: { [FEATURE_ID]: stored } });
    const shell = (): ReactElement => (
      <FeatureLayoutShell featureId={FEATURE_ID} tabs={{ ...tabs }} />
    );
    const view = render(shell());
    view.rerender(shell());

    const [first, ...rest] = seenLayoutStates;
    expect(first?.splitRoot).toEqual(flatLayoutState().splitRoot);
    for (const seen of rest) expect(seen).toBe(first);
    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]).toBe(stored);
  });

  it("marks the shell whose top-left pane is the root pane", () => {
    const corner = (): string | null => {
      const view = render(<FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} />);
      const value = view.container
        .querySelector("[data-feature-layout-shell]")
        ?.getAttribute("data-root-pane-corner");
      view.unmount();
      return value ?? null;
    };
    const split = (rootFirst: boolean): FeatureLayoutState => {
      const root = {
        type: "leaf" as const,
        id: ROOT_LEAF_ID,
        tabIds: ["agent" as const],
        activeTabId: "agent" as const,
      };
      const git = {
        type: "leaf" as const,
        id: "pane-git",
        tabIds: ["git" as const],
        activeTabId: "git" as const,
      };
      return {
        ...flatLayoutState(),
        splitRoot: {
          type: "split",
          orientation: "horizontal",
          children: rootFirst ? [root, git] : [git, root],
        },
      };
    };

    expect(corner()).toBe("true");
    useFeatureLayoutStore.setState({ features: { [FEATURE_ID]: split(true) } });
    expect(corner()).toBe("true");
    useFeatureLayoutStore.setState({ features: { [FEATURE_ID]: split(false) } });
    expect(corner()).toBeNull();
  });

  it("marks the shell whose root pane shares the top edge with a card", () => {
    const leaf = (id: string, tab: "agent" | "git" | "terminal" | "plugin:graph") => ({
      type: "leaf" as const,
      id,
      tabIds: [tab],
      activeTabId: tab,
    });
    const root = leaf(ROOT_LEAF_ID, "agent");
    const besideTopCard = (
      orientation: "horizontal" | "vertical",
      children: [ReturnType<typeof leaf>, ReturnType<typeof leaf>],
    ): string | null => {
      useFeatureLayoutStore.setState({
        features: {
          [FEATURE_ID]: {
            ...flatLayoutState(),
            splitRoot: { type: "split", orientation, children },
          },
        },
      });
      const view = render(<FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} />);
      const value = view.container
        .querySelector("[data-feature-layout-shell]")
        ?.getAttribute("data-root-beside-top-card");
      view.unmount();
      return value ?? null;
    };

    expect(besideTopCard("horizontal", [root, leaf("git", "git")])).toBe("true");
    expect(besideTopCard("horizontal", [leaf("git", "git"), root])).toBe("true");
    expect(besideTopCard("vertical", [root, leaf("term", "terminal")])).toBeNull();
    expect(besideTopCard("vertical", [leaf("term", "terminal"), root])).toBeNull();
    // A pane whose only tab is unavailable is hidden: no card beside the root.
    expect(besideTopCard("horizontal", [root, leaf("graph", "plugin:graph")])).toBeNull();
  });

  it("shows only the focused tab in fullscreen and leaves the stored split untouched", () => {
    const stored: FeatureLayoutState = {
      ...flatLayoutState(),
      focusedPaneId: "pane-git",
      splitRoot: {
        type: "split",
        orientation: "horizontal",
        children: [
          { type: "leaf", id: ROOT_LEAF_ID, tabIds: ["agent"], activeTabId: "agent" },
          { type: "leaf", id: "pane-git", tabIds: ["git"], activeTabId: "git" },
        ],
      },
    };
    useFeatureLayoutStore.setState({ features: { [FEATURE_ID]: stored } });
    const view = render(<FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} />);
    const shell = (): Element | null => view.container.querySelector("[data-feature-layout-shell]");
    expect(seenLayoutStates.at(-1)).toBe(stored);
    expect(shell()?.getAttribute("data-layout-fullscreen")).toBeNull();

    act(() => useLayoutFullscreenStore.getState().toggle());
    expect(seenLayoutStates.at(-1)?.splitRoot).toMatchObject({
      type: "leaf",
      activeTabId: "git",
    });
    expect(shell()?.getAttribute("data-layout-fullscreen")).toBe("true");
    expect(useFeatureLayoutStore.getState().features[FEATURE_ID]).toBe(stored);

    act(() => useLayoutFullscreenStore.getState().toggle());
    expect(seenLayoutStates.at(-1)).toBe(stored);
  });

  it("ignores fullscreen where splits are off", () => {
    useLayoutFullscreenStore.setState({ active: true });
    const view = render(
      <FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} splitsEnabled={false} />,
    );
    expect(
      view.container
        .querySelector("[data-feature-layout-shell]")
        ?.getAttribute("data-layout-fullscreen"),
    ).toBeNull();
  });
});
