import {
  CodeIcon,
  GitCompareArrowsIcon,
  FileTextIcon,
  GlobeIcon,
  HouseIcon,
  TerminalIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { Profiler, useLayoutEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

import { flatLayoutState, ROOT_LEAF_ID, type TabKind } from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { makeTabHostKey, requestTabMount, useTabHostRegistry } from "@/stores/tab-host-registry";

import { TabContentRegistry } from "./TabContentRegistry";
import { announceTabMove, whenTabMoved } from "./tab-moves";
import type { FeatureTabs } from "./types";

const FEATURE_ID = 3;

const tabs: FeatureTabs = {
  agent: { label: "Agent", Icon: AgentIcon, content: <span>agent-body</span> },
  home: { label: "Home", Icon: HouseIcon, content: <span>home-body</span> },
  terminal: { label: "Terminal", Icon: TerminalIcon, content: <span>terminal-body</span> },
  git: { label: "Git", Icon: GitCompareArrowsIcon, content: <span>git-body</span> },
  editor: { label: "Editor", Icon: CodeIcon, content: <span>editor-body</span> },
  browser: { label: "Browser", Icon: GlobeIcon, content: <span>browser-body</span> },
  preview: { label: "Preview", Icon: FileTextIcon, content: <span>preview-body</span> },
};

function mountedTabs(): TabKind[] {
  return [...document.querySelectorAll<HTMLElement>("[data-tab-mount]")]
    .filter((el) => el.textContent)
    .map((el) => el.dataset.tabMount as TabKind);
}

describe("TabContentRegistry", () => {
  beforeEach(() => {
    useFeatureLayoutStore.setState({ features: {} });
    useTabHostRegistry.setState({ hosts: {} });
    for (const el of document.querySelectorAll("[data-tab-mount]")) el.remove();
  });

  it("mounts only the visible tab, then keeps visited tabs mounted", () => {
    const view = render(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("agent")}
        mountVisibleOnly
      />,
    );
    expect(mountedTabs()).toEqual(["agent"]);

    view.rerender(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("terminal")}
        mountVisibleOnly
      />,
    );
    // Terminal became visible; agent stays mounted so its live session (xterm,
    // WS) survives the switch.
    expect(mountedTabs().sort()).toEqual(["agent", "terminal"]);
  });

  it("tells what a tab holds that it was put in a pane, then in another", () => {
    const layoutState = flatLayoutState("agent");
    const key = makeTabHostKey(FEATURE_ID, ROOT_LEAF_ID);
    const host = (): HTMLElement => document.body.appendChild(document.createElement("div"));
    const [from, to] = [host(), host()];
    useTabHostRegistry.setState({ hosts: { [key]: from } });
    const panes: (Element | null | undefined)[] = [];
    function Content() {
      const ref = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        const element = ref.current;
        return element
          ? whenTabMoved(element, () => panes.push(element.parentElement?.parentElement))
          : undefined;
      }, []);
      return <div ref={ref} />;
    }
    const { unmount } = render(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={{ ...tabs, agent: { ...tabs.agent, content: <Content /> } }}
        layoutState={layoutState}
      />,
    );
    expect(panes).toEqual([from]);
    act(() => useTabHostRegistry.setState({ hosts: { [key]: to } }));
    expect(panes).toEqual([from, to]);
    unmount();
    announceTabMove(document.body);
    expect(panes).toHaveLength(2);
  });

  it("mounts every tab when mountVisibleOnly is off", () => {
    render(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("agent")}
      />,
    );
    expect(mountedTabs().sort()).toEqual([
      "agent",
      "browser",
      "editor",
      "git",
      "home",
      "preview",
      "terminal",
    ]);
  });

  it("mounts the requested editor content hidden in the current layout", () => {
    const view = render(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("terminal")}
        mountVisibleOnly
      />,
    );
    expect(mountedTabs()).toEqual(["terminal"]);
    expect(requestTabMount(FEATURE_ID + 1, "editor")).toBe(false);
    act(() => expect(requestTabMount(FEATURE_ID, "editor")).toBe(true));
    expect(mountedTabs().sort()).toEqual(["editor", "terminal"]);
    expect(document.querySelector<HTMLElement>('[data-tab-mount="editor"]')?.style.display).toBe(
      "none",
    );
    view.unmount();
    expect(requestTabMount(FEATURE_ID, "editor")).toBe(false);
  });

  // The visited-tab effect is keyed on a joined string rather than on
  // `layoutState`, precisely so a new-but-equivalent layout object — which is
  // what the shell produced on every render before it was memoized — is inert.
  it("ignores a new layout object that describes the same visible tabs", () => {
    const view = render(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("agent")}
        mountVisibleOnly
      />,
    );
    view.rerender(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={tabs}
        layoutState={flatLayoutState("agent")}
        mountVisibleOnly
      />,
    );
    expect(mountedTabs()).toEqual(["agent"]);
  });

  it("creates a plugin tab's mount while it is defined and placed, and removes it after", () => {
    const GRAPH = "plugin:graph" as const;
    const withGraph: FeatureTabs = {
      ...tabs,
      [GRAPH]: {
        label: "Graph",
        Icon: GlobeIcon,
        content: <span>graph-body</span>,
        closable: true,
      },
    };
    const placed = flatLayoutState("agent", [GRAPH]);
    const graphMount = (): Element | null => document.querySelector(`[data-tab-mount="${GRAPH}"]`);

    const view = render(
      <TabContentRegistry featureId={FEATURE_ID} tabs={tabs} layoutState={placed} />,
    );
    expect(graphMount()).toBeNull();

    // Defined but not placed: the mount exists but stays empty and detached.
    view.rerender(
      <TabContentRegistry
        featureId={FEATURE_ID}
        tabs={withGraph}
        layoutState={flatLayoutState("agent")}
      />,
    );
    expect(mountedTabs()).not.toContain(GRAPH);

    view.rerender(
      <TabContentRegistry featureId={FEATURE_ID} tabs={withGraph} layoutState={placed} />,
    );
    const mount = graphMount();
    expect(mount?.textContent).toBe("graph-body");

    // Same mount across re-renders with a fresh `tabs` object.
    view.rerender(
      <TabContentRegistry featureId={FEATURE_ID} tabs={{ ...withGraph }} layoutState={placed} />,
    );
    expect(graphMount()).toBe(mount);

    view.rerender(<TabContentRegistry featureId={FEATURE_ID} tabs={tabs} layoutState={placed} />);
    expect(graphMount()).toBeNull();
    expect(mount?.isConnected).toBe(false);
    expect(mountedTabs().sort()).toEqual([
      "agent",
      "browser",
      "editor",
      "git",
      "home",
      "preview",
      "terminal",
    ]);
  });

  it("does not re-render when another feature registers or unregisters a host", () => {
    const onRender = vi.fn();
    render(
      <Profiler id="registry" onRender={onRender}>
        <TabContentRegistry
          featureId={FEATURE_ID}
          tabs={tabs}
          layoutState={flatLayoutState("agent")}
          mountVisibleOnly
        />
      </Profiler>,
    );
    const rendersAfterMount = onRender.mock.calls.length;
    const otherHost = document.createElement("div");

    act(() => {
      useTabHostRegistry.getState().registerHost(makeTabHostKey(999, "root"), otherHost);
      useTabHostRegistry.getState().unregisterHost(makeTabHostKey(999, "root"), otherHost);
    });

    expect(onRender).toHaveBeenCalledTimes(rendersAfterMount);

    // Registering a host for this feature still triggers a re-render to re-parent the tab mount.
    const ownHost = document.createElement("div");
    act(() => {
      useTabHostRegistry.getState().registerHost(makeTabHostKey(FEATURE_ID, "root"), ownHost);
    });
    expect(onRender.mock.calls.length).toBeGreaterThan(rendersAfterMount);
  });
});
