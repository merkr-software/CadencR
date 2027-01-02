import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { createTestQueryClient, render, screen } from "@/test-utils";
import { startPendingQuery } from "@/test-fixtures/render-with-queries";
import type { FeatureSetting } from "@/api/generated";
import { act, waitFor } from "@testing-library/react";
import React from "react";

const mocks = vi.hoisted(() => {
  const mockUseParams = vi.fn(() => ({ sessionId: "ws-feature-35" }));
  const mockUseSearch = vi.fn(() => ({ cwd: "/test/path", featureId: 35, projectId: 1 }));
  const mockAgentVisible = vi.fn(() => true);
  const mockSplitEditorFocused = vi.fn(() => false);
  const mockFocusPromptBar = vi.fn();
  const mockFocusActiveInput = vi.fn();
  const mockSetFeatureSettingMutateAsync = vi.fn().mockResolvedValue(undefined);
  const mockSetWorkspaceSettingMutateAsync = vi.fn().mockResolvedValue(undefined);
  const mockDeliverPrompt = vi.fn();
  const mockToastError = vi.fn();
  const mockListBranches = vi.fn().mockResolvedValue([]);
  const mockCheckoutBranchMutateAsync = vi.fn().mockResolvedValue({ success: true });
  // What the session store holds: read through selectors, `getState` and
  // `subscribe` alike (the workspace reads its session entry off the store).
  const wsStore: { state: Record<string, unknown> } = { state: {} };
  return {
    wsStore,
    mockGetBranch: vi.fn(),
    mockCompactSession: vi.fn(),
    mockClearSession: vi.fn(),
    compactAction: false,
    mockFeatureSettings: vi.fn(),
    mockUseParams,
    mockUseSearch,
    mockAgentVisible,
    mockSplitEditorFocused,
    mockFocusPromptBar,
    mockFocusActiveInput,
    mockSetFeatureSettingMutateAsync,
    mockSetWorkspaceSettingMutateAsync,
    mockDeliverPrompt,
    mockToastError,
    mockListBranches,
    mockCheckoutBranchMutateAsync,
  };
});

vi.mock("@/hooks/useEditorBackend", () => ({
  useEditorBackend: () => ({ kind: "codemirror", id: "codemirror" }),
}));
vi.mock("@/hooks/useOpenEditorFile", () => ({ useOpenEditorFile: () => vi.fn() }));
// Starting on another machine is covered by its own tests: here every send stays local.
vi.mock("@/hooks/useLaunchOnMachine", () => ({ useLaunchOnMachine: () => async () => false }));
vi.mock("@/lib/mesh/launch-plan", () => ({
  planLaunch: () => Promise.resolve({ kind: "here" }),
  registerLaunchPlanner: () => () => undefined,
  sharedLaunchPlan: () => null,
  endLaunchPlan: () => undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (_path: string) => (opts: { component: unknown; validateSearch: unknown }) => ({
    options: opts,
    useSearch: mocks.mockUseSearch,
    useParams: mocks.mockUseParams,
  }),
  useNavigate: () => vi.fn(),
  Navigate: () => null,
  useRouterState: (options?: {
    select?: (state: {
      location: { pathname: string; search?: Record<string, unknown> };
    }) => unknown;
  }) => {
    const state = { location: { pathname: "/" } };
    return options?.select ? options.select(state) : state;
  },
  Link: ({ children, to }: { children: unknown; to: string }) => {
    const React = require("react");
    return React.createElement("a", { href: to }, children);
  },
}));

vi.mock("@tanstack/react-hotkeys", () => ({ useHotkeys: vi.fn() }));

vi.mock("@/components/FeatureTopBar", () => ({
  FeatureTopBar: ({ featureId }: { featureId: number }) => (
    <div data-testid="feature-top-bar">FeatureTopBar {featureId}</div>
  ),
}));

vi.mock("@/components/feature-layout/FeatureLayoutShell", () => ({
  FeatureLayoutShell: ({ tabs }: { tabs: Record<string, { content: React.ReactNode }> }) => (
    <div data-testid="feature-layout-shell">
      <div data-testid="agent-pane">{tabs.agent.content}</div>
      <div data-testid="terminal-pane">{tabs.terminal.content}</div>
      <div data-testid="git-pane">{tabs.git.content}</div>
      <div data-testid="editor-pane">{tabs.editor.content}</div>
    </div>
  ),
}));

// Custom tabs read the plugin-tab list and session status, which this
// test's `@/api/generated` mock doesn't provide; none is placed here anyway.
vi.mock("@/components/plugin-tabs/usePluginTabContext", () => ({
  usePluginTabContext: () => null,
}));
vi.mock("@/components/plugin-tabs/usePluginTabDefs", () => ({
  usePluginTabsAhead: (): void => {},
  usePluginTabDefs: () => ({ plugin: {}, replacements: {} }),
}));

vi.mock("@/components/FeatureTerminalTab", () => ({
  FeatureTerminalTab: () => <div data-testid="terminal-tab" />,
}));

vi.mock("@/components/FeatureGitTab", () => ({
  FeatureGitTab: () => <div data-testid="git-tab" />,
}));

// The conversation view is a lazy chunk (`agent-session-chunk`); mock the module it loads.
vi.mock("@/components/agent-session/AgentSession", () => ({
  AgentSession: vi.fn((props: { ref?: unknown }) => {
    const React = require("react") as typeof import("react");
    React.useImperativeHandle(
      props.ref as React.Ref<{ focusPromptBar: () => void; focusActiveInput: () => void }>,
      () => ({
        focusPromptBar: mocks.mockFocusPromptBar,
        focusActiveInput: mocks.mockFocusActiveInput,
      }),
      [],
    );
    return <div data-testid="agent-session" />;
  }),
}));

vi.mock("@/components/editor/FeatureEditorTab", () => ({
  default: vi.fn(() => <div data-testid="editor-tab" />),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: mocks.mockToastError,
  },
}));

vi.mock("@/hooks/useWebSocketSession", () => {
  const controls = () => ({
    hasBlocks: false,
    isConnected: false,
    initSession: vi.fn(),
    sendPrompt: vi.fn(),
    deliverPrompt: mocks.mockDeliverPrompt,
    interrupt: vi.fn(),
    clearSession: mocks.mockClearSession,
    compactSession: mocks.mockCompactSession,
    pendingPermission: null,
    respondToPermission: vi.fn(),
    pendingQuestions: [],
    respondToQuestion: vi.fn(),
    permissionMode: "acceptEdits",
    setPermissionMode: vi.fn(),
    pendingPlanApproval: null,
    approvePlan: vi.fn(),
    requestPlanChanges: vi.fn(),
    contextUsage: null,
    currentModelId: null,
    setModel: vi.fn(),
    hasFileChanges: false,
    runtimeSessionId: null,
    hasMore: false,
    loadOlderMessages: vi.fn(),
  });
  return {
    useWebSocketSessionControls: vi.fn(controls),
    useSessionTranscript: vi.fn(() => ({ blocks: [], rootBlocks: [], status: "idle" })),
  };
});

vi.mock("@/stores/ws-session-store", () => ({
  useWsSessionStore: Object.assign(
    vi.fn((selector: (state: unknown) => unknown) => selector(mocks.wsStore.state)),
    {
      getState: () => mocks.wsStore.state,
      subscribe: () => () => {},
    },
  ),
}));

vi.mock("@/stores/feature-layout-store", () => {
  interface MockLeaf {
    type: "leaf";
    id: string;
    tabIds: string[];
    activeTabId: string;
  }

  interface MockSplit {
    type: "split";
    children: [MockNode, MockNode];
  }

  type MockNode = MockLeaf | MockSplit;
  interface MockLayout {
    splitRoot: MockNode;
    focusedPaneId: string;
  }

  const findLeafById = (node: MockNode, id: string): MockLeaf | null => {
    if (node.type === "leaf") return node.id === id ? node : null;
    return findLeafById(node.children[0], id) ?? findLeafById(node.children[1], id);
  };
  const findPaneContaining = (node: MockNode, tab: string): MockLeaf | null => {
    if (node.type === "leaf") return node.tabIds.includes(tab) ? node : null;
    return findPaneContaining(node.children[0], tab) ?? findPaneContaining(node.children[1], tab);
  };
  const makeLayout = (): MockLayout =>
    mocks.mockSplitEditorFocused()
      ? {
          splitRoot: {
            type: "split",
            children: [
              { type: "leaf", id: "root", tabIds: ["agent"], activeTabId: "agent" },
              { type: "leaf", id: "editor-pane", tabIds: ["editor"], activeTabId: "editor" },
            ],
          },
          focusedPaneId: "editor-pane",
        }
      : {
          splitRoot: {
            type: "leaf",
            id: "root",
            tabIds: ["agent", "terminal", "git", "editor"],
            activeTabId: mocks.mockAgentVisible() ? "agent" : "editor",
          },
          focusedPaneId: "root",
        };

  return {
    useFeatureLayoutStore: vi.fn((selector) => {
      if (typeof selector === "function") {
        return selector({
          features: {
            35: { version: 1, ...makeLayout(), appliedLayoutId: null },
          },
          setPaneActiveTab: vi.fn(),
        });
      }
      return undefined;
    }),
    selectFeatureLayout: () => (s: { features: Record<number, unknown> }) => s.features[35],
    findLeafById,
    getFocusedTab: (state: MockLayout): string | null =>
      findLeafById(state.splitRoot, state.focusedPaneId)?.activeTabId ?? null,
    isTabVisible: (state: MockLayout, tab: string): boolean =>
      findPaneContaining(state.splitRoot, tab)?.activeTabId === tab,
  };
});

vi.mock("@/hooks/useSaveLastOpenedFeature", () => ({
  useSaveLastOpenedFeature: vi.fn(),
}));

vi.mock("@/hooks/useResolvedModel", () => ({
  useResolvedModel: vi.fn(() => ({
    resolveProvider: vi.fn(() => "claude_code"),
    resolveModel: vi.fn(() => "claude-opus-4-5"),
  })),
}));

vi.mock("@/contexts/ResolvedModelContext", () => ({
  ResolvedModelProvider: ({ children }: { children: React.ReactNode }) => children,
  useResolvedModelContext: vi.fn(() => ({
    resolveProvider: vi.fn(() => "claude_code"),
    resolveModel: vi.fn(() => "claude-opus-4-5"),
  })),
}));

vi.mock("@/api/agentRuntime", () => ({
  DEFAULT_CLAUDE_PROFILE_NAME: "default",
  useAgentCatalog: vi.fn(() => ({
    data: {
      default_provider: "claude_code",
      providers: [
        {
          id: "claude_code",
          label: "Claude",
          compact_action: mocks.compactAction,
          status: "available",
          models: [{ id: "claude-opus-4-5", label: "Opus" }],
          default_model: "claude-opus-4-5",
        },
      ],
    },
    isLoading: false,
  })),
  useClaudeCodeProfiles: vi.fn(() => ({
    data: { active: "default", profiles: [{ name: "bedrock", env: {} }] },
    isLoading: false,
    isError: false,
  })),
  useAgentProfiles: vi.fn(() => ({
    data: {
      active_profile: "default",
      default_profile: "default",
      profiles: [{ id: "bedrock", label: "Bedrock", is_default: false }],
    },
    isLoading: false,
    isError: false,
  })),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  // Keys and enums; every request the page makes is replaced below.
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeature: (id: number, options?: { query?: { select?: (feature: object) => unknown } }) => {
    const feature = { id, project_id: 1, status: "active" };
    return { data: options?.query?.select?.(feature) ?? feature };
  },
  useGetBranch: mocks.mockGetBranch,
  getGetBranchQueryOptions: (params: { project_id: number }) => ({
    queryKey: ["getBranch", params.project_id],
    queryFn: () => mocks.mockGetBranch().data,
  }),
  useGetFeatureSettings: mocks.mockFeatureSettings,
  getGetFeatureSettingsQueryOptions: (id: number) => ({
    queryKey: [`/api/features/${id}/settings`],
    queryFn: () => mocks.mockFeatureSettings().data,
  }),
  useGetProjectSettings: vi.fn(() => ({ data: [] })),
  getGetProjectSettingsQueryKey: (id: number) => [`/api/projects/${id}/settings`],
  useGetGitStatus: vi.fn(() => ({ data: undefined })),
  useListProjects: vi.fn(() => ({ data: [{ id: 1, name: "Test Project", path: "/test/path" }] })),
  useListFeatureWorktrees: vi.fn(() => ({ data: [], isLoading: false, error: null })),
  useGetWorkspaceSetting: vi.fn(() => ({ data: { value: "false" } })),
  useSetWorkspaceSetting: vi.fn(() => ({
    mutateAsync: mocks.mockSetWorkspaceSettingMutateAsync,
    isPending: false,
  })),
  // The backend confirms the project default, so the picked mode applies.
  useSetProjectSetting: vi.fn(() => ({
    mutate: vi.fn((_vars: unknown, options?: { onSuccess?: () => void }) => options?.onSuccess?.()),
    isPending: false,
  })),
  useSetFeatureSetting: vi.fn(() => ({ mutateAsync: mocks.mockSetFeatureSettingMutateAsync })),
  useCheckoutBranch: vi.fn(() => ({ mutateAsync: mocks.mockCheckoutBranchMutateAsync })),
  useStartRoute: vi.fn(() => ({ mutateAsync: vi.fn().mockResolvedValue(undefined as never) })),
  useOpenFileRoute: vi.fn(() => ({ mutateAsync: vi.fn().mockResolvedValue(undefined as never) })),
  getListBranchesQueryKey: vi.fn((params: { project_id: number }) => [
    "listBranches",
    params.project_id,
  ]),
  getGetBranchQueryKey: vi.fn((params: { project_id: number }) => ["getBranch", params.project_id]),
  getGetGitStatusQueryKey: vi.fn((params: { feature_id: number }) => [
    "getGitStatus",
    params.feature_id,
  ]),
  getGetWorkspaceSettingQueryKey: vi.fn((key: string) => ["getWorkspaceSetting", key]),
  listBranches: mocks.mockListBranches,
  useListBranches: vi.fn(() => ({ data: undefined, isLoading: false, isError: false })),
}));

vi.mock("@/hooks/useGitStatusSubscription", () => ({
  useGitStatusSubscription: vi.fn(),
}));

import { WorkspacePool } from "@/components/workspace-pool/WorkspacePool";
import { AgentSession } from "@/components/agent-session/AgentSession";
import { preloadAgentSession } from "@/components/lazy/agent-session-chunk";
/**
 * The conversation as the root's conversation layer shows it: the route's
 * params and search, through the pool (the route component itself renders
 * nothing; see `ConversationLayer`).
 */
function WsSessionPage() {
  const { sessionId } = mocks.mockUseParams();
  const search = mocks.mockUseSearch() as { cwd: string; featureId: number; projectId: number };
  return <WorkspacePool target={{ sessionId, ...search, focusTab: undefined }} />;
}

function lastAgentSessionProps(): Record<string, unknown> {
  const calls = vi.mocked(AgentSession).mock.calls;
  return calls[calls.length - 1]?.[0] as unknown as Record<string, unknown>;
}

function renderPendingPlainFolder(mode: "new" | "reuse") {
  mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
  mocks.mockFeatureSettings.mockReturnValue({ data: [{ key: "worktree_mode", value: mode }] });
  render(<WsSessionPage />);
  return lastAgentSessionProps().onSend as (text: string) => Promise<void>;
}

async function setModeBranchAndSend(args: { mode: string; branch?: string | null }): Promise<void> {
  render(<WsSessionPage />);
  await act(async () => {
    (lastAgentSessionProps().onWorktreeModeChange as (m: string) => void)(args.mode);
  });
  if (args.branch !== undefined) {
    await act(async () => {
      (lastAgentSessionProps().onWorktreeBranchChange as (b: string | null) => void)(
        args.branch ?? null,
      );
    });
  }
  const onSend = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
  await act(async () => {
    await onSend("hello");
  });
}

describe("WsSessionPage route", () => {
  // As at boot outside the phone layout: the conversation's chunk is loaded
  // before the first conversation renders, so it renders in one pass.
  beforeAll(async () => {
    await preloadAgentSession();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.mocked(AgentSession).mockClear();
    mocks.mockFeatureSettings.mockReturnValue({ data: [] });
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: true, branch: "main" } });
    mocks.mockFocusPromptBar.mockClear();
    mocks.mockFocusActiveInput.mockClear();
    mocks.mockDeliverPrompt.mockClear();
    mocks.mockCompactSession.mockClear();
    mocks.mockClearSession.mockClear();
    mocks.compactAction = false;
    mocks.mockToastError.mockClear();
    mocks.mockListBranches.mockReset();
    mocks.mockListBranches.mockResolvedValue([]);
    mocks.mockCheckoutBranchMutateAsync.mockClear();
    mocks.mockSetFeatureSettingMutateAsync.mockReset();
    mocks.mockSetFeatureSettingMutateAsync.mockResolvedValue(undefined);
    mocks.mockSetWorkspaceSettingMutateAsync.mockReset();
    mocks.mockSetWorkspaceSettingMutateAsync.mockResolvedValue(undefined);
    mocks.mockUseParams.mockReturnValue({ sessionId: "ws-feature-35" });
    mocks.mockUseSearch.mockReturnValue({ cwd: "/test/path", featureId: 35, projectId: 1 });
    mocks.mockAgentVisible.mockReturnValue(true);
    mocks.mockSplitEditorFocused.mockReturnValue(false);
    mocks.wsStore.state = { sessions: {}, requestSlashCommands: vi.fn() };
  });

  it("mounts non-agent tab bodies only after the conversation has painted", async () => {
    vi.useFakeTimers();
    try {
      render(<WsSessionPage />);
      expect(screen.getByTestId("agent-session")).toBeInTheDocument();
      expect(screen.queryByTestId("terminal-tab")).not.toBeInTheDocument();
      expect(screen.queryByTestId("git-tab")).not.toBeInTheDocument();
      expect(screen.queryByTestId("editor-tab")).not.toBeInTheDocument();
      expect(document.querySelector('[data-deferred-tab="Terminal"]')).not.toBeNull();

      // The gate opens one painted frame after mount, then tabs reveal one
      // painted frame apart in priority order (editor → git → terminal →
      // browser): a frame callback and a task per step.
      for (let step = 0; step < 16; step += 1) {
        act(() => {
          vi.runOnlyPendingTimers();
        });
      }
      vi.useRealTimers();

      // Each tab body is its own chunk: it shows once that chunk resolves.
      expect(await screen.findByTestId("terminal-tab")).toBeInTheDocument();
      expect(await screen.findByTestId("git-tab")).toBeInTheDocument();
      expect(await screen.findByTestId("editor-tab")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("forwards session todos to AgentSession when the agent tab is visible", () => {
    const todos = [{ content: "do x", status: "pending" as const, activeForm: "doing x" }];
    mocks.wsStore.state = {
      sessions: { "ws-feature-35": { todos, blocks: [], queuedPrompts: [], initRequestId: null } },
      requestSlashCommands: vi.fn(),
      retryWorktreeSetup: vi.fn(),
    };
    mocks.mockAgentVisible.mockReturnValue(true);
    mocks.mockSplitEditorFocused.mockReturnValue(false);
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().todos).toEqual(todos);
  });

  it("passes null todos to AgentSession when the agent tab is hidden", () => {
    const todos = [{ content: "do x", status: "pending" as const, activeForm: "doing x" }];
    mocks.wsStore.state = {
      sessions: { "ws-feature-35": { todos, blocks: [], queuedPrompts: [], initRequestId: null } },
      requestSlashCommands: vi.fn(),
      retryWorktreeSetup: vi.fn(),
    };
    mocks.mockAgentVisible.mockReturnValue(false);
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().todos).toBeNull();
  });

  it("focuses the agent prompt on mount only when the agent tab owns focus", async () => {
    render(<WsSessionPage />);
    await waitFor(() => expect(mocks.mockFocusPromptBar).toHaveBeenCalled());
  });

  it("does not steal focus back to the agent prompt when the editor tab owns focus", async () => {
    mocks.mockSplitEditorFocused.mockReturnValue(true);
    render(<WsSessionPage />);
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(mocks.mockFocusPromptBar).not.toHaveBeenCalled();
  });

  it("toasts and aborts the send when saving worktree settings fails (does not call deliverPrompt)", async () => {
    mocks.mockSetFeatureSettingMutateAsync.mockRejectedValueOnce(new Error("disk full"));

    render(<WsSessionPage />);
    await act(async () => {
      (lastAgentSessionProps().onWorktreeModeChange as (m: string) => void)("branch_worktree");
    });
    const onSend = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => {
      await expect(onSend("hello")).rejects.toThrow("disk full");
    });
    expect(
      mocks.mockToastError.mock.calls.some((call) => /worktree settings/i.test(String(call[0]))),
    ).toBe(true);
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
  });

  it("toasts and rethrows when a queued prompt is never delivered", async () => {
    mocks.mockDeliverPrompt.mockRejectedValueOnce(
      new Error("The session could not start: Failed to create/find session in database"),
    );

    render(<WsSessionPage />);
    const onSend = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => {
      await expect(onSend("hello")).rejects.toThrow("could not start");
    });
    expect(mocks.mockToastError).toHaveBeenCalledWith(
      "The session could not start: Failed to create/find session in database",
      { scope: { featureId: 35 } },
    );
  });

  it("keeps a plain folder usable without mounting Git or requesting a worktree", async () => {
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    render(<WsSessionPage />);
    expect(await screen.findByText("This folder doesn’t use Git.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByTestId("git-tab")).not.toBeInTheDocument();
    expect(lastAgentSessionProps().worktreeMode).toBeUndefined();
    expect(lastAgentSessionProps().onWorktreeModeChange).toBeUndefined();
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => send("hello"));
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith(
      "hello",
      expect.objectContaining({ branchSetup: undefined }),
    );
    expect(mocks.mockCheckoutBranchMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
  });

  it.each(["new", "reuse"] as const)(
    "uses the plain folder on send without asking about a pending %s worktree",
    async (mode) => {
      const send = renderPendingPlainFolder(mode);
      expect(lastAgentSessionProps().needsFolderChoice).toBe(false);
      expect(lastAgentSessionProps().disabled).toBe(false);
      expect(lastAgentSessionProps().worktreeMode).toBeUndefined();
      expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
      await act(async () => send("hello"));
      expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenCalledExactlyOnceWith({
        id: 35,
        data: { key: "worktree_mode", value: "skip" },
      });
      expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenCalledBefore(
        mocks.mockDeliverPrompt,
      );
      expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith(
        "hello",
        expect.objectContaining({ branchSetup: undefined }),
      );
      expect(mocks.mockCheckoutBranchMutateAsync).not.toHaveBeenCalled();
    },
  );

  it.each([
    { cached: [], current: [{ key: "worktree_mode", value: "new" }], writes: 1 },
    {
      cached: [{ key: "worktree_mode", value: "new" }],
      current: [
        { key: "worktree_mode", value: "new" },
        { key: "worktree_setup_step", value: "ready" },
      ],
      writes: 0,
    },
  ])(
    "waits for the settings refresh before sending with cached $cached",
    async ({ cached, current, writes }) => {
      const queryClient = createTestQueryClient();
      const key = ["/api/features/35/settings"];
      queryClient.setQueryData(key, cached);
      const finishRead = startPendingQuery<FeatureSetting[]>(queryClient, key);
      mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
      mocks.mockFeatureSettings.mockReturnValue({ data: cached });
      render(<WsSessionPage />, { queryClient });
      const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
      await act(async () => {
        const delivery = send("hello");
        await Promise.resolve();
        expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
        expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
        await finishRead(current);
        await delivery;
      });
      expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenCalledTimes(writes);
      expect(mocks.mockDeliverPrompt).toHaveBeenCalledOnce();
    },
  );

  it("reuses the confirmed folder setting if delivery fails and the user retries", async () => {
    mocks.mockDeliverPrompt.mockRejectedValueOnce(new Error("offline"));
    const send = renderPendingPlainFolder("new");
    await act(async () => {
      await expect(send("hello")).rejects.toThrow("offline");
      await send("hello");
    });
    expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenCalledOnce();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledTimes(2);
  });

  it("preserves the pending worktree if Git returns during drafting", async () => {
    const send = renderPendingPlainFolder("new");
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: true, branch: "main" } });
    await act(async () => send("hello"));
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledOnce();
  });

  it("leaves a pending choice untouched for local session actions", async () => {
    mocks.compactAction = true;
    const send = renderPendingPlainFolder("new");
    await act(async () => {
      await send("/clear");
      await send("/compact");
    });
    expect(mocks.mockClearSession).toHaveBeenCalledOnce();
    expect(mocks.mockCompactSession).toHaveBeenCalledOnce();
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
  });

  it("leaves the explanation in the composer if Git was just initialized", async () => {
    const send = renderPendingPlainFolder("new");
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: true, branch: null } });
    await act(async () => {
      await expect(send("hello")).rejects.toThrow("Worktree unavailable");
    });
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
    expect(mocks.mockToastError).not.toHaveBeenCalled();
  });

  it("keeps a prompt unsent if checking the pending choice fails", async () => {
    const send = renderPendingPlainFolder("reuse");
    mocks.mockFeatureSettings.mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    await act(async () => {
      await expect(send("hello")).rejects.toThrow("read failed");
    });
    expect(mocks.mockToastError).toHaveBeenCalledWith("read failed", { scope: { featureId: 35 } });
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
  });

  it("keeps the prompt unsent if the plain folder setting cannot be saved", async () => {
    mocks.mockSetFeatureSettingMutateAsync.mockRejectedValueOnce(new Error("disk full"));
    const send = renderPendingPlainFolder("new");
    await act(async () => {
      await expect(send("hello")).rejects.toThrow("disk full");
    });
    expect(mocks.mockToastError).toHaveBeenCalledWith("disk full", { scope: { featureId: 35 } });
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
  });

  it("preserves a pending choice in a Git repository without a first commit", async () => {
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: true, branch: null } });
    mocks.mockFeatureSettings.mockReturnValue({ data: [{ key: "worktree_mode", value: "new" }] });
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().needsFolderChoice).toBe(true);
    expect(lastAgentSessionProps().disabled).toBe(true);
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await expect(send("hello")).rejects.toThrow("Worktree unavailable");
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
  });

  it("respects legacy skip_worktree before an unfinished worktree mode", async () => {
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    mocks.mockFeatureSettings.mockReturnValue({
      data: [
        { key: "worktree_mode", value: "new" },
        { key: "skip_worktree", value: "true" },
      ],
    });
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().needsFolderChoice).toBe(false);
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => send("hello"));
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledOnce();
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    { key: "worktree_setup_step", value: "ready" },
    { key: "worktree_setup_step", value: "setup_running" },
    { key: "worktree_setup_step", value: "setup_error" },
    { key: "worktree_path", value: "/test/worktree" },
  ])("preserves the worktree when $key is $value", async (setting) => {
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    mocks.mockFeatureSettings.mockReturnValue({
      data: [{ key: "worktree_mode", value: "new" }, setting],
    });
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().needsFolderChoice).toBe(false);
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => send("hello"));
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
  });

  it("keeps a live worktree when the stored choice still looks unfinished", async () => {
    mocks.mockGetBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    mocks.mockFeatureSettings.mockReturnValue({ data: [{ key: "worktree_mode", value: "new" }] });
    mocks.wsStore.state.sessions = {
      "ws-feature-35": { blocks: [], queuedPrompts: [], worktreePath: "/test/worktree" },
    };
    render(<WsSessionPage />);
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => send("hello"));
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledOnce();
  });

  it("does not dispatch into the project while Git detection is unresolved", async () => {
    mocks.mockGetBranch.mockReturnValue({ data: undefined });
    render(<WsSessionPage />);
    expect(lastAgentSessionProps().disabled).toBe(true);
    const send = lastAgentSessionProps().onSend as (text: string) => Promise<void>;
    await act(async () => {
      await expect(send("hello")).rejects.toThrow("Loading branch options");
    });
    expect(mocks.mockDeliverPrompt).not.toHaveBeenCalled();
  });

  it("persists reuse settings and starts a worktree for the branch_worktree mode", async () => {
    await setModeBranchAndSend({ mode: "branch_worktree", branch: "feat/attached" });
    expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenNthCalledWith(1, {
      id: 35,
      data: { key: "worktree_reuse_branch", value: "feat/attached" },
    });
    expect(mocks.mockSetFeatureSettingMutateAsync).toHaveBeenNthCalledWith(2, {
      id: 35,
      data: { key: "worktree_mode", value: "reuse" },
    });
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: { kind: "worktree" },
      claudeProfile: "default",
    });
  });

  it("sends a new worktree's base with the prompt, saving no settings first", async () => {
    await setModeBranchAndSend({ mode: "from_branch_worktree", branch: "develop" });
    // The service records the choice before provisioning: no round trip
    // delays the first prompt.
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: { kind: "new_worktree", baseBranch: "develop" },
      claudeProfile: "default",
    });
  });

  it("signals a project-path new branch (no worktree) for the from_branch mode", async () => {
    await setModeBranchAndSend({ mode: "from_branch", branch: "develop" });
    // No worktree feature settings: the backend forks the branch after
    // auto-naming, signalled via the prompt's `branchSetup` (not a pre-send op).
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: { kind: "project_branch", base: "develop" },
      claudeProfile: "default",
    });
  });

  it("checks out the picked branch (no worktree) for the on_branch mode", async () => {
    await setModeBranchAndSend({ mode: "on_branch", branch: "feat/unattached" });
    expect(mocks.mockCheckoutBranchMutateAsync).toHaveBeenCalledWith({
      data: { project_id: 1, feature_id: 35, branch: "feat/unattached" },
    });
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: undefined,
      claudeProfile: "default",
    });
  });

  it("does not persist settings, checkout, or start a worktree for on_branch on the default branch", async () => {
    await setModeBranchAndSend({ mode: "on_branch" });
    expect(mocks.mockCheckoutBranchMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockSetFeatureSettingMutateAsync).not.toHaveBeenCalled();
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: undefined,
      claudeProfile: "default",
    });
  });

  it("forwards the selected Claude profile with prompt sends", async () => {
    render(<WsSessionPage />);
    const onSend = lastAgentSessionProps().onSend as (
      text: string,
      attachments?: unknown[],
      claudeProfile?: string,
    ) => Promise<void>;

    await act(async () => {
      await onSend("hello", undefined, "bedrock");
    });

    // No saved project preference: a first prompt isolates in its own worktree.
    expect(mocks.mockDeliverPrompt).toHaveBeenCalledWith("hello", {
      projectId: 1,
      attachments: undefined,
      branchSetup: { kind: "new_worktree", baseBranch: null },
      claudeProfile: "bedrock",
    });
  });
});
