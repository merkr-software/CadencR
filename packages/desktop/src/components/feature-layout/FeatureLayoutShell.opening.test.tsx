import type { ReactElement, ReactNode } from "react";
import { act, render } from "@testing-library/react";
import { GlobeIcon, GitCompareArrowsIcon, HouseIcon } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentIcon } from "@/components/AgentIcon";
import {
  LAYOUT_STATE_KEY,
  ROOT_LEAF_ID,
  type FeatureLayoutState,
  type TabKind,
} from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { getLeaves } from "@/stores/feature-layout-tree";

import { FeatureLayoutShell } from "./FeatureLayoutShell";
import type { InterfaceOpening } from "./InterfaceOpening";
import type { FeatureTabs } from "./types";

/** What the shell reads, behind the real hydration. */
interface Read<T> {
  data: T | undefined;
  isLoading: boolean;
}

const reads = vi.hoisted(() => ({
  settings: { data: undefined, isLoading: true } as Read<Array<{ key: string; value: string }>>,
  layouts: { data: undefined, isLoading: true } as Read<never[]>,
}));
type OpeningProps = InterfaceOpening["props"];
const opening = vi.hoisted(() => ({ props: [] as OpeningProps[] }));

vi.mock("@/api/generated", () => {
  const idle = { data: undefined, isLoading: false };
  const read =
    (name: keyof typeof reads) =>
    (...args: unknown[]) => {
      const options = args.at(-1) as { query: { enabled: boolean } };
      return options.query.enabled ? reads[name] : idle;
    };
  return { useGetFeatureSettings: read("settings"), useListLayouts: read("layouts") };
});
vi.mock("./InterfaceOpening", () => ({
  InterfaceOpening: (props: OpeningProps): null => {
    opening.props.push(props);
    return null;
  },
}));
vi.mock("./TabContentRegistry", () => ({ TabContentRegistry: (): null => null }));
vi.mock("./SplitTreeRenderer", () => ({
  SplitTreeRenderer: ({ rootStripTabsEnd }: { rootStripTabsEnd?: ReactNode }) => rootStripTabsEnd,
}));
vi.mock("./LayoutShortcutBindings", () => ({ LayoutShortcutBindings: (): null => null }));
vi.mock("@/hooks/useFeatureLayoutPersistence", () => ({
  useFeatureLayoutPersistence: (): void => {},
}));
vi.mock("@/hooks/useSetting", () => ({ useSetting: () => ({ value: null, isFetched: true }) }));
vi.mock("@/hooks/useRootPaneCard", () => ({ useRootPaneCard: () => false }));
vi.mock("@/hooks/useFeatureLayoutHotkeys", () => ({ useFeatureLayoutHotkeys: (): void => {} }));
vi.mock("@/lib/auto-layout/useAutoLayoutTarget", () => ({ useAutoLayoutTarget: (): void => {} }));

const FEATURE_ID = 11;

const tabs: FeatureTabs = {
  agent: { label: "Agent", Icon: AgentIcon, content: null },
  home: { label: "Home", Icon: HouseIcon, content: null },
  git: { label: "Git", Icon: GitCompareArrowsIcon, content: null },
  browser: { label: "Browser", Icon: GlobeIcon, content: null },
  terminal: { label: "Terminal", Icon: GlobeIcon, content: null },
  editor: { label: "Editor", Icon: GlobeIcon, content: null },
  preview: { label: "Preview", Icon: GlobeIcon, content: null },
};

/** The user's own: one tab beside the agent. */
function saved(beside: TabKind): Array<{ key: string; value: string }> {
  const layout: FeatureLayoutState = {
    version: 1,
    splitRoot: {
      type: "split",
      orientation: "horizontal",
      children: [
        { type: "leaf", id: ROOT_LEAF_ID, tabIds: ["agent", "home"], activeTabId: "agent" },
        { type: "leaf", id: "side", tabIds: [beside], activeTabId: beside },
      ],
    },
    focusedPaneId: ROOT_LEAF_ID,
    appliedLayoutId: null,
  };
  return [{ key: LAYOUT_STATE_KEY, value: JSON.stringify(layout) }];
}

const shell = (props: { agentOnly: boolean; splitsEnabled?: boolean }): ReactElement => (
  <FeatureLayoutShell featureId={FEATURE_ID} tabs={tabs} rootStripTabsEnd="add a tab" {...props} />
);
const last = (): OpeningProps | undefined => opening.props.at(-1);
const paneIds = (): string[] => (last() ? getLeaves(last()!.splitRoot).map(({ id }) => id) : []);

describe("FeatureLayoutShell, on the first message", () => {
  beforeEach(() => {
    opening.props = [];
    reads.settings = { data: saved("git"), isLoading: false };
    reads.layouts = { data: [], isLoading: false };
    useFeatureLayoutStore.setState({ features: {} });
  });

  it("opens on the user's layout in the commit that ends the draft", () => {
    const view = render(shell({ agentOnly: true }));
    expect(last()?.closed).toBe(true);
    expect(paneIds()).toEqual([ROOT_LEAF_ID]);
    expect(useFeatureLayoutStore.getState().features).toEqual({});

    view.rerender(shell({ agentOnly: false }));
    expect(last()?.closed).toBe(false);
    expect(paneIds()).toEqual([ROOT_LEAF_ID, "side"]);
    // Never open on a layout that is not the user's.
    for (const { closed, splitRoot } of opening.props) {
      expect(getLeaves(splitRoot)).toHaveLength(closed ? 1 : 2);
    }
  });

  it("stays closed until the layout is read, and opens on the app's when it can't be", () => {
    reads.settings = { data: undefined, isLoading: true };
    const view = render(shell({ agentOnly: true }));
    view.rerender(shell({ agentOnly: false }));
    expect(last()?.closed).toBe(true);
    // Not there either until it opens: it comes in with the other controls.
    expect(view.queryByText("add a tab")).toBeNull();

    reads.settings = { data: undefined, isLoading: false };
    view.rerender(shell({ agentOnly: false }));
    expect(last()?.closed).toBe(false);
    expect(paneIds()).toHaveLength(2);
    expect(view.queryByText("add a tab")).not.toBeNull();
  });

  it("does not close again when splits are allowed later", () => {
    const view = render(shell({ agentOnly: true, splitsEnabled: false }));
    view.rerender(shell({ agentOnly: false, splitsEnabled: false }));
    expect(last()?.closed).toBe(false);

    const before = opening.props.length;
    reads.settings = { data: undefined, isLoading: true };
    view.rerender(shell({ agentOnly: false }));
    act(() => useFeatureLayoutStore.getState().ensureInitialized(FEATURE_ID));
    expect(opening.props.slice(before).some(({ closed }) => closed)).toBe(false);
  });

  it("names the panes whose view is native, the browser's too", () => {
    reads.settings = { data: saved("browser"), isLoading: false };
    const view = render(shell({ agentOnly: true }));
    view.rerender(shell({ agentOnly: false }));
    expect(last()?.nativePaneIds).toEqual(["side"]);
  });
});
