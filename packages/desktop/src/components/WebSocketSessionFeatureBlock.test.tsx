import { BROWSER_DEFAULT_MODE_SETTING_KEY } from "@/lib/browser-settings";
import { createMockGitStatus } from "@/test-fixtures";
import { act, createTestQueryClient, fireEvent, screen } from "@/test-utils";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { WebSocketSessionFeatureBlock } from "./WebSocketSessionFeatureBlock";
import {
  renderWithQueries,
  startedFeature,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import {
  getGetFeatureQueryKey,
  type GetGitStatusParams,
  type GitStatusSnapshot,
} from "@/api/generated";

beforeEach(rejectApiRequests);

// Keep the subscription and its initial read active as the workspace is shown.
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getGitStatus: async ({ feature_id }: GetGitStatusParams): Promise<GitStatusSnapshot> =>
    createMockGitStatus({ feature_id, current_branch: "topic", computed_at: 1 }),
}));

const render = renderWithQueries(
  startedFeature(1),
  unsetSettings(
    "browser_internal_domains",
    BROWSER_DEFAULT_MODE_SETTING_KEY,
    "editor_max_tabs",
    "editor_backend",
    "editor_vim_mode_level",
  ),
);

const mocks = vi.hoisted(() => ({
  FeatureLayoutShell: vi.fn(() => null),
  setPaneActiveTab: vi.fn(),
  useSessionFeatureData: vi.fn(),
  useSessionControls: vi.fn(),
  useSessionRefs: vi.fn(),
  useWsSessionEffects: vi.fn(),
  useWsSessionShortcuts: vi.fn(),
  useSessionTabs: vi.fn(() => ({})),
  focusedTabId: "agent",
  visibleTabs: new Set<string>(),
}));

vi.mock("@/components/FeatureTopBar", () => ({
  FeatureTopBar: () => <div data-testid="feature-top-bar" />,
}));

vi.mock("@/components/feature-layout/FeatureLayoutContext", () => ({
  FeatureLayoutProvider: ({ children }: { children: ReactNode }) => children,
  useFeatureLayoutContext: () => null,
}));

vi.mock("@/components/editor/EditorFuzzyShortcut", () => ({
  EditorFuzzyShortcut: () => null,
}));

vi.mock("@/components/feature-layout/FeatureLayoutShell", () => ({
  FeatureLayoutShell: mocks.FeatureLayoutShell,
}));

vi.mock("@/hooks/useSaveLastOpenedFeature", () => ({
  useSaveLastOpenedFeature: vi.fn(),
}));

vi.mock("@/stores/feature-layout-store", () => {
  const state = {
    features: {},
    setPaneActiveTab: mocks.setPaneActiveTab,
  };
  const useFeatureLayoutStore = Object.assign(
    (
      selector: (state: {
        features: Record<number, unknown>;
        setPaneActiveTab: typeof mocks.setPaneActiveTab;
      }) => unknown,
    ): unknown => selector(state),
    { getState: () => state },
  );
  return {
    findPaneContaining: () => null,
    getFocusedTab: () => mocks.focusedTabId,
    isTabVisible: (_layout: unknown, tab: string) => mocks.visibleTabs.has(tab),
    selectFeatureLayout: () => () => ({}),
    useFeatureLayoutStore,
  };
});

vi.mock("@/components/WebSocketSessionFeatureBlockHooks", () => ({
  useSessionFeatureData: mocks.useSessionFeatureData,
  useSessionControls: mocks.useSessionControls,
  useSessionRefs: mocks.useSessionRefs,
  useWsSessionEffects: mocks.useWsSessionEffects,
  useWsSessionShortcuts: mocks.useWsSessionShortcuts,
}));

vi.mock("@/components/WebSocketSessionFeatureBlockTabs", () => ({
  useSessionTabs: mocks.useSessionTabs,
  tabsBeforeFirstPrompt: (tabs: object, disabledReason: string) => ({ ...tabs, disabledReason }),
}));

const NO_TABS_READY = {
  home: false,
  editor: false,
  git: false,
  terminal: false,
  browser: false,
  preview: false,
};
const ALL_TABS_READY = {
  home: true,
  editor: true,
  git: true,
  terminal: true,
  browser: true,
  preview: true,
};

// The gate opens one painted frame after mount, then each tab is revealed one
// painted frame after the previous one: a frame callback and a task per step,
// each scheduled by the commit before it. Enough rounds to reveal them all.
function flushTabReadiness(): void {
  for (let round = 0; round < 16; round += 1) {
    act(() => {
      vi.runOnlyPendingTimers();
    });
  }
}

describe("WebSocketSessionFeatureBlock", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mocks.focusedTabId = "agent";
    mocks.useSessionFeatureData.mockReturnValue({
      projectPath: "/repo",
      gitStats: undefined,
      gitBranch: undefined,
      git: { hasGit: true, branch: "main" },
      featureSettings: {},
      session: { serverSessionId: "" },
      effectiveCwd: "/repo",
      requestSlashCommands: vi.fn(),
      handleRetryWorktreeSetup: vi.fn(),
    });
    mocks.useSessionControls.mockReturnValue({
      ws: { sendPrompt: vi.fn() },
      featureSettings: {},
    });
    mocks.useSessionRefs.mockReturnValue({
      agent: { current: null },
      terminal: { current: null },
      editor: { current: null },
    });
  });

  it("puts an embedded pane's title and controls on the line of its tabs", () => {
    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
        embedded
        stripTitle={<h3>Fix the login</h3>}
        stripActions={<button type="button">Enlarge</button>}
      />,
    );

    expect(mocks.FeatureLayoutShell).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rootStripTitle: expect.anything(),
        rootStripActions: expect.anything(),
        splitsEnabled: false,
        tabPlacement: "top",
      }),
      undefined,
    );
    expect(screen.queryByTestId("feature-top-bar")).toBeNull();
  });

  it("gives the message field of an agent just created in a pane the focus", async () => {
    const focusPromptBar = vi.fn();
    mocks.useSessionRefs.mockReturnValue({
      agent: { current: { focusPromptBar } },
      terminal: { current: null },
      editor: { current: null },
    });
    // The pane has no saved layout, and nothing to wait for.
    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
        layoutFeatureId={-1}
        embedded
        requestedFocusTab="agent"
      />,
    );
    await vi.waitFor(() => expect(focusPromptBar).toHaveBeenCalledTimes(1));
  });

  it("holds its composer alone until the first prompt, whatever the saved layout shows", () => {
    vi.useFakeTimers();
    mocks.focusedTabId = "terminal";
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(getGetFeatureQueryKey(1), { staleTime: Infinity });
    queryClient.setQueryData(getGetFeatureQueryKey(1), {
      id: 1,
      project_id: 2,
      status: "provisional",
    });
    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
        requestedFocusTab="git"
      />,
      { queryClient },
    );
    flushTabReadiness();
    expect(mocks.FeatureLayoutShell).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentOnly: true,
        tabs: expect.objectContaining({ disabledReason: "Available after the first message" }),
      }),
      undefined,
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: NO_TABS_READY, agentVisible: true }),
    );
    expect(mocks.useWsSessionEffects).toHaveBeenLastCalledWith(
      expect.objectContaining({ focusedTabId: "agent" }),
    );
  });

  it("does not mount hidden non-agent panes during route open", () => {
    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
      />,
    );

    const layoutCalls = mocks.FeatureLayoutShell.mock.calls as unknown as Array<[unknown]>;
    const props = layoutCalls.at(-1)?.[0];
    expect(props).toEqual(expect.objectContaining({ mountInactiveTabs: false }));
  });

  it("defers non-agent data and tab hydration on initial route open", () => {
    vi.useFakeTimers();

    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
      />,
    );

    expect(mocks.useSessionFeatureData).toHaveBeenLastCalledWith(
      "ws-feature-1",
      "/repo",
      1,
      2,
      expect.objectContaining({
        gitMetadataEnabled: false,
        projectLookupEnabled: false,
      }),
    );
    expect(mocks.useSessionControls).toHaveBeenLastCalledWith(
      "ws-feature-1",
      1,
      2,
      "/repo",
      expect.objectContaining({
        agentCatalogEnabled: false,
      }),
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: NO_TABS_READY }),
    );
  });

  it("enables deferred non-agent work after the agent-first delay", () => {
    vi.useFakeTimers();

    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
      />,
    );

    flushTabReadiness();

    expect(mocks.useSessionControls).toHaveBeenLastCalledWith(
      "ws-feature-1",
      1,
      2,
      "/repo",
      expect.objectContaining({ agentCatalogEnabled: true }),
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: ALL_TABS_READY }),
    );
  });

  it.each([false, true])(
    "rechecks once when Git is opened after the folder changed (has Git: %s)",
    (hasGit) => {
      const retry = vi.fn();
      mocks.useSessionFeatureData.mockReturnValue({
        ...mocks.useSessionFeatureData(),
        git: { hasGit, branch: hasGit ? "main" : undefined, retry },
      });
      const props = { sessionId: "ws-feature-1", cwd: "/notes", featureId: 1, projectId: 2 };
      mocks.focusedTabId = "terminal";
      const { rerender } = render(<WebSocketSessionFeatureBlock {...props} />);
      expect(retry).not.toHaveBeenCalled();
      mocks.focusedTabId = "git";
      rerender(<WebSocketSessionFeatureBlock {...props} />);
      rerender(<WebSocketSessionFeatureBlock {...props} />);
      expect(retry).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps deferred non-agent work enabled after returning from a non-agent tab", () => {
    vi.useFakeTimers();

    const props = {
      sessionId: "ws-feature-1",
      cwd: "/repo",
      featureId: 1,
      projectId: 2,
    };
    const { rerender } = render(<WebSocketSessionFeatureBlock {...props} />);

    flushTabReadiness();
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: ALL_TABS_READY }),
    );

    // Once fully revealed, tabs stay ready across focus changes — the gate and
    // stagger don't reset within the same conversation.
    mocks.focusedTabId = "editor";
    rerender(<WebSocketSessionFeatureBlock {...props} />);
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: ALL_TABS_READY }),
    );

    mocks.focusedTabId = "agent";
    rerender(<WebSocketSessionFeatureBlock {...props} />);
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: ALL_TABS_READY }),
    );
  });

  it("keeps non-agent work enabled after a pre-delay manual non-agent visit", () => {
    vi.useFakeTimers();

    const props = {
      sessionId: "ws-feature-1",
      cwd: "/repo",
      featureId: 1,
      projectId: 2,
    };
    const { rerender } = render(<WebSocketSessionFeatureBlock {...props} />);
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: NO_TABS_READY }),
    );

    // The focused non-agent tab opens immediately — no waiting on the gate.
    mocks.focusedTabId = "editor";
    rerender(<WebSocketSessionFeatureBlock {...props} />);
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: expect.objectContaining({ editor: true }) }),
    );

    // The gate stays latched after returning to agent, so the stagger still
    // finishes revealing every tab.
    mocks.focusedTabId = "agent";
    rerender(<WebSocketSessionFeatureBlock {...props} />);
    flushTabReadiness();
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: ALL_TABS_READY }),
    );
  });

  it("does not defer when opening directly to a non-agent tab", () => {
    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
        requestedFocusTab="git"
      />,
    );

    expect(mocks.useSessionControls).toHaveBeenLastCalledWith(
      "ws-feature-1",
      1,
      2,
      "/repo",
      expect.objectContaining({ agentCatalogEnabled: true }),
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: expect.objectContaining({ git: true }) }),
    );
  });

  it("does not defer when the restored focused tab is non-agent", () => {
    mocks.focusedTabId = "editor";

    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
      />,
    );

    expect(mocks.useSessionControls).toHaveBeenLastCalledWith(
      "ws-feature-1",
      1,
      2,
      "/repo",
      expect.objectContaining({ agentCatalogEnabled: true }),
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: expect.objectContaining({ editor: true }) }),
    );
  });

  describe("Git status", () => {
    const git = () => useGitStatusStore.getState();
    const subscribeGitStatus = vi.fn((featureId: number) => {
      git().setSubscription(featureId, "pending");
      return () => git().setSubscription(featureId);
    });
    const block = { sessionId: "ws-feature-1", cwd: "/repo", featureId: 1, projectId: 2 };

    beforeEach(() => {
      vi.useFakeTimers();
      mocks.visibleTabs.clear();
      useSessionStatusStore.setState({ isConnected: true, subscribeGitStatus });
    });
    afterEach(() => {
      useSessionStatusStore.setState(useSessionStatusStore.getInitialState());
      useGitStatusStore.setState(useGitStatusStore.getInitialState());
    });

    it("is followed once the deferred work opens", () => {
      render(<WebSocketSessionFeatureBlock {...block} />);
      expect(subscribeGitStatus).not.toHaveBeenCalled();
      flushTabReadiness();
      expect(subscribeGitStatus).toHaveBeenCalledWith(1);
    });

    it("is not followed by an embedded card that shows neither Git nor Home", () => {
      render(<WebSocketSessionFeatureBlock {...block} embedded />);
      flushTabReadiness();
      expect(subscribeGitStatus).not.toHaveBeenCalled();
    });

    it.each(["git", "home"])("is followed by an embedded card that shows its %s tab", (tab) => {
      // One pane only: the tab it shows is the focused one.
      mocks.focusedTabId = tab;
      mocks.visibleTabs.add(tab);
      render(<WebSocketSessionFeatureBlock {...block} embedded />);
      flushTabReadiness();
      expect(subscribeGitStatus).toHaveBeenCalledWith(1);
    });

    it("renders nothing of the workspace again when it is hidden and shown", async () => {
      const activity = createWorkspaceActivity(true);
      render(
        <WorkspaceActivityProvider value={activity}>
          <WebSocketSessionFeatureBlock {...block} />
        </WorkspaceActivityProvider>,
      );
      flushTabReadiness();
      act(() => git().setSubscription(1, "answered"));
      mocks.FeatureLayoutShell.mockClear();
      mocks.useSessionFeatureData.mockClear();

      await act(async () => activity.set(false));
      await act(async () => activity.set(true));
      act(() => git().setSubscription(1, "answered"));

      expect(subscribeGitStatus).toHaveBeenCalledTimes(2);
      expect(mocks.useSessionFeatureData).not.toHaveBeenCalled();
      expect(mocks.FeatureLayoutShell).not.toHaveBeenCalled();
    });
  });

  it("stamps the agent section as the drop zone and highlights only on file drags", () => {
    const { container } = render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
      />,
    );
    const section = container.querySelector<HTMLElement>(
      'section[data-agent-prompt-id="ws:ws-feature-1"]',
    );
    expect(section).not.toBeNull();
    if (!section) throw new Error("section missing");

    // Text drags must not toggle the highlight — only File drags do.
    act(() => {
      fireEvent.dragEnter(section, { dataTransfer: { types: ["text/plain"] } });
    });
    expect(section.getAttribute("data-agent-dragover")).toBeNull();

    // A real file drag flips on the highlight via `data-agent-dragover`.
    act(() => {
      fireEvent.dragEnter(section, { dataTransfer: { types: ["Files"] } });
    });
    expect(section.getAttribute("data-agent-dragover")).toBe("true");

    // Leaving the section entirely (relatedTarget outside) clears it.
    act(() => {
      fireEvent.dragLeave(section, { dataTransfer: { types: ["Files"] } });
    });
    expect(section.getAttribute("data-agent-dragover")).toBeNull();
  });

  it("hydrates an embedded non-agent tab only when that tab is focused", () => {
    mocks.focusedTabId = "terminal";

    render(
      <WebSocketSessionFeatureBlock
        sessionId="ws-feature-1"
        cwd="/repo"
        featureId={1}
        projectId={2}
        embedded
      />,
    );

    expect(mocks.useSessionControls).toHaveBeenLastCalledWith(
      "ws-feature-1",
      1,
      2,
      "/repo",
      expect.objectContaining({
        agentCatalogEnabled: false,
      }),
    );
    expect(mocks.useSessionTabs).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabReady: expect.objectContaining({ terminal: true }) }),
    );
  });
});
