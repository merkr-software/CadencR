import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { createEvent, fireEvent, screen, waitFor, within } from "@/test-utils";
import { noPluginIndicators, renderWithQueries } from "@/test-fixtures/render-with-queries";
import userEvent from "@testing-library/user-event";
import { usePrStatusStore } from "@/stores/usePrStatusStore";
import { useListFeatures } from "@/api/generated";
import { ProjectFeatures } from "./ProjectFeatures";
import { shouldIgnoreFeatureRowKeyDown } from "./ProjectFeatureRow";
import { resetMockIds } from "@/test-fixtures";
import { ROOT_LEAF_ID } from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { useBrowserStore } from "@/stores/browser-store";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { resetPersistedIdSets } from "@/test/persisted-id-set-mock";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(noPluginIndicators);

beforeEach(rejectApiRequests);
// Row focus opens menus in this suite. Conversation preloading is covered separately.
// The mesh rows (launch queue, other machines' projects) have their own tests.
vi.mock("@/components/QueuedLaunchRows", () => ({ QueuedLaunchRows: () => null }));
vi.mock("@/components/SidebarRemoteProjects", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RemoteProjectRows: () => null,
}));

vi.mock("@/hooks/useFeatureRowSummary", () => ({ useFeatureRowSummary: () => undefined }));
vi.mock("@/hooks/useConversationPreloadIntent", () => ({ useFeaturePrefetch: () => vi.fn() }));
vi.mock("@/hooks/useRouteFeatureIds", () => ({ useIsRouteFeature: () => false }));

const mockMoveConversation = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/hooks/useManualConversationOrder", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  moveConversation: mockMoveConversation,
}));

const formFactor = vi.hoisted(() => ({ phone: false, touch: false }));
vi.mock("@/hooks/useIsMobile", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIsMobile: () => formFactor.phone,
}));
vi.mock("@/hooks/useIsTouchDevice", () => ({ useIsTouchDevice: () => formFactor.touch }));

vi.mock("@/hooks/usePersistedIdSet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/persisted-id-set-mock")),
}));

type UserEvent = ReturnType<typeof userEvent.setup>;

async function openLabelEditor(user: UserEvent, featureText: string): Promise<void> {
  const row = screen.getByText(featureText).closest("[role=button]");
  if (!row) throw new Error(`Feature row not found for "${featureText}"`);
  fireEvent.contextMenu(row);
  await user.click(await screen.findByText("Set label"));
  await screen.findByText("Set feature label");
}

const mockNavigate = vi.fn();
const _mockInvalidate = vi.fn();
const mockUpdateLabel = vi.fn();
const mockUpdateStatus = vi.fn();
const mockUpdatePinned = vi.fn();
const mockDelete = vi.fn();
const mockDeleteWorktree = vi.fn();
const mockDeleteBranch = vi.fn();
const mockDisconnectSession = vi.fn();

const { mockCopyToClipboard, mockListFeatureLabels } = vi.hoisted(() => ({
  mockCopyToClipboard: vi.fn<(text: string, successLabel: string) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  mockListFeatureLabels:
    vi.fn<
      (
        params: unknown,
        options?: unknown,
      ) => { data: string[] | undefined; isLoading: boolean; error: Error | null }
    >(),
}));
interface MockFeatureWorktreeInfo {
  feature_id: number;
  worktree_path: string;
  worktree_branch: string | null;
  is_default_branch: boolean;
  is_main_worktree: boolean;
  live: boolean;
}

interface MockStatsParams {
  feature_id: number;
}

interface MockStatsResult {
  data: { insertions: number; deletions: number } | undefined;
}

interface MockUpdateStatusVariables {
  id: number;
  data: { status: "active" | "archived" };
}

const mockBranch = vi.hoisted(() =>
  vi.fn(() => ({ data: { has_git: true, branch: "main" as string | null } })),
);
const { mockListFeatureWorktrees, mockGetGitStatus, mockUseGetStats } = vi.hoisted(() => ({
  mockListFeatureWorktrees: vi.fn<() => { data: MockFeatureWorktreeInfo[] }>(() => ({
    data: [],
  })),
  mockGetGitStatus: vi.fn(() => ({ data: undefined, isLoading: false })),
  mockUseGetStats: vi.fn<(params: MockStatsParams) => MockStatsResult>(() => ({
    data: undefined,
  })),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: mockCopyToClipboard,
}));

const mockFeatures = [
  {
    id: 1,
    title: "Feature One",
    status: "active",
    label: "Review",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 2,
    title: "Feature Two",
    status: "active",
    label: "Blocked",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-02T00:00:00Z",
  },
  {
    id: 3,
    title: "Session One",
    status: "active",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-03T00:00:00Z",
  },
  {
    id: 4,
    title: "Archived Session",
    status: "archived",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-04T00:00:00Z",
  },
];

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  FeatureStatus: { active: "active", archived: "archived" },
  useArchiveFeature: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useGetFeatureArchivePreview: vi.fn(() => ({
    data: { parent_ids: [], descendant_ids: [], has_relations: false },
    isLoading: false,
    isFetching: false,
    error: null,
  })),
  // Exercise the inline archive count until the count query resolves.
  useGetArchivedFeatureCount: () => ({ data: undefined }),
  useListFeatures: vi.fn(() => ({ data: mockFeatures })),
  useListFeatureLabels: mockListFeatureLabels,
  useListFeaturePorts: vi.fn(() => ({ data: [], error: null })),
  useListFeatureActivity: vi.fn(() => ({
    data: [
      {
        feature_id: 1,
        shell_count: 2,
      },
      {
        feature_id: 2,
        shell_count: 0,
      },
    ],
    error: null,
  })),
  useUpdateFeatureLabel: vi.fn(
    (opts?: { mutation?: { onSuccess?: (data: unknown, variables: unknown) => void } }) => ({
      mutate: (data: unknown) => {
        mockUpdateLabel(data);
        opts?.mutation?.onSuccess?.({}, data);
      },
      isPending: false,
    }),
  ),
  useUpdateFeatureStatus: vi.fn(
    (opts?: {
      mutation?: { onSuccess?: (data: unknown, variables: MockUpdateStatusVariables) => void };
    }) => ({
      mutate: (data: MockUpdateStatusVariables) => {
        mockUpdateStatus(data);
        opts?.mutation?.onSuccess?.({}, data);
      },
    }),
  ),
  useUpdateFeaturePinned: vi.fn((opts?: { mutation?: { onSuccess?: () => void } }) => ({
    mutate: (data: unknown) => {
      mockUpdatePinned(data);
      opts?.mutation?.onSuccess?.();
    },
  })),
  useDeleteFeature: vi.fn(
    (opts?: { mutation?: { onSuccess?: (data: unknown, variables: unknown) => void } }) => ({
      mutateAsync: async (data: unknown) => {
        mockDelete(data);
        opts?.mutation?.onSuccess?.({}, data);
      },
    }),
  ),
  useDeleteWorktree: vi.fn(() => ({ mutateAsync: mockDeleteWorktree })),
  useDeleteFeatureBranch: vi.fn(() => ({ mutateAsync: mockDeleteBranch })),
  useKillTerminalSessions: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useCheckBranchDelete: vi.fn(() => ({
    data: { branch: "feature/a", target_branch: "main", merged: true },
  })),
  useIsFeatureEmpty: vi.fn(() => ({
    data: { empty: false },
    isLoading: false,
    isFetching: false,
    error: null,
  })),
  useGetGitStatus: mockGetGitStatus,
  getListFeaturesQueryKey: vi.fn((id: number) => ["features", "list", id]),
  getGetFeatureQueryKey: vi.fn((id: number) => ["features", "detail", id]),
  getGetFeatureSettingsQueryKey: vi.fn((id: number) => ["features", "settings", id]),
  useListProjectWorktrees: vi.fn(() => ({ data: [] })),
  useListFeatureWorktrees: mockListFeatureWorktrees,
  useGetBranch: mockBranch,
  useGetStats: mockUseGetStats,
  getFeatureAgentState: vi.fn(() => Promise.resolve({ sessions: [] })),
  getGetFeatureAgentStateQueryKey: (id: number) => [`/api/features/${id}/agent-state`] as const,
  getBranch: vi.fn(() => Promise.resolve({ branch: "main" })),
  getGetBranchQueryKey: (params: unknown) => [`/api/git/branch`, params] as const,
  getStats: vi.fn(() => Promise.resolve({ insertions: 0, deletions: 0 })),
  getGetStatsQueryKey: (params: unknown) => [`/api/git/stats`, params] as const,
}));

vi.mock("@/stores/ws-session-store", () => ({
  useWsSessionStore: Object.assign(
    vi.fn((selector: (s: { sessions: Record<string, unknown> }) => unknown) =>
      selector({ sessions: {} }),
    ),
    {
      getState: () => ({ disconnect: mockDisconnectSession, sessions: {} }),
      subscribe: () => () => {},
    },
  ),
}));

describe("ProjectFeatures", () => {
  beforeEach(() => {
    // Fixture dates are fixed in the past: keep every conversation out of "Dormant".
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never" },
    });
    resetPersistedIdSets();
    resetMockIds();
    mockNavigate.mockClear();
    mockUpdateLabel.mockClear();
    mockListFeatureLabels.mockReset();
    mockListFeatureLabels.mockReturnValue({ data: [], isLoading: false, error: null });
    mockUpdateStatus.mockClear();
    mockUpdatePinned.mockClear();
    mockDelete.mockClear();
    mockDeleteWorktree.mockClear();
    mockDeleteBranch.mockClear();
    mockDisconnectSession.mockClear();
    mockCopyToClipboard.mockClear();
    mockListFeatureWorktrees.mockReturnValue({ data: [] });
    mockGetGitStatus.mockReturnValue({ data: undefined, isLoading: false });
    mockUseGetStats.mockReturnValue({ data: undefined });
    useFeatureLayoutStore.setState({ features: {} });
    useBrowserStore.setState({ snapshot: null, countsByScope: { 1: 3 } });
  });

  it("renders feature list", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(screen.getByText("Feature One")).toBeInTheDocument();
    expect(screen.getByText("Feature Two")).toBeInTheDocument();
    expect(screen.getByText("Session One")).toBeInTheDocument();
    expect(screen.queryByText("Archived Session")).not.toBeInTheDocument();
  });

  it("nests an active child and toggles its subtree without navigating", () => {
    // Every render must see the hierarchy: toggling re-renders the list.
    const hierarchy = {
      data: [
        mockFeatures[0],
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
      ],
    } as ReturnType<typeof useListFeatures>;
    vi.mocked(useListFeatures).mockReturnValue(hierarchy);
    onTestFinished(() => {
      vi.mocked(useListFeatures).mockImplementation(
        () => ({ data: mockFeatures }) as ReturnType<typeof useListFeatures>,
      );
    });

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={2}
        onSelectFeature={vi.fn()}
      />,
    );

    // The row stays full width while its content carries the nesting depth.
    const childRow = screen.getByText("Feature Two").closest("[role=button]");
    const childrenWrap = childRow?.closest("[data-feature-subtree-children='1']");
    expect(childrenWrap).toBeInTheDocument();
    expect(childrenWrap?.querySelector(".bg-sidebar-border")).not.toBeInTheDocument();
    expect(childRow).toHaveAttribute("data-feature-depth", "1");
    expect(childRow?.querySelector("[data-feature-hierarchy-gutter]")).toHaveStyle({
      marginInlineStart: "16px",
    });

    // The parent exposes an expand/collapse twisty for its subtree.
    const parentRow = screen.getByText("Feature One").closest("[role=button]");
    const collapseButton = within(parentRow as HTMLElement).getByRole("button", {
      name: "Collapse child sessions",
    });
    fireEvent.click(collapseButton);
    expect(screen.queryByText("Feature Two")).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(
      within(parentRow as HTMLElement).getByRole("button", {
        name: "Expand child sessions",
      }),
    );
    expect(screen.getByText("Feature Two")).toBeInTheDocument();

    // Active-row color is the shared `bg-sidebar-accent` — identical at every depth.
    expect(childRow).toHaveClass("bg-sidebar-accent");
  });

  it("shows a collapsed child's activity on its parent row", () => {
    const hierarchy = {
      data: [
        mockFeatures[0],
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
      ],
    } as ReturnType<typeof useListFeatures>;
    vi.mocked(useListFeatures).mockReturnValue(hierarchy);
    useSessionStatusStore.setState({
      bySession: { 50: { featureId: 2, status: "agent", kind: null, seq: 1 } },
    });
    onTestFinished(() => {
      useSessionStatusStore.setState({ bySession: {} });
      vi.mocked(useListFeatures).mockImplementation(
        () => ({ data: mockFeatures }) as ReturnType<typeof useListFeatures>,
      );
    });

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    const parentRow = screen.getByText("Feature One").closest("[role=button]") as HTMLElement;
    expect(within(parentRow).queryByLabelText("Agent working")).not.toBeInTheDocument();

    fireEvent.click(within(parentRow).getByRole("button", { name: "Collapse child sessions" }));
    expect(within(parentRow).getByLabelText("Agent working")).toBeInTheDocument();
  });

  it("narrows to the filter's matches and leaves archives out", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
        filterMatch={new Set([2])}
      />,
    );
    expect(screen.getByText("Feature Two")).toBeInTheDocument();
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
    expect(screen.queryByText(/Archived \(/)).not.toBeInTheDocument();
  });

  // jsdom has no layout: real spacing (including an empty leaf gutter) needs the running app.
  it("keeps the hierarchy control before the content of every root feature", () => {
    vi.mocked(useListFeatures).mockReturnValueOnce({
      data: [
        mockFeatures[0],
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
        mockFeatures[2],
      ],
    } as ReturnType<typeof useListFeatures>);

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    const parentRow = screen.getByText("Feature One").closest("[role=button]");
    const leafRow = screen.getByText("Session One").closest("[role=button]");
    const parentGutter = parentRow?.querySelector("[data-feature-hierarchy-gutter]");
    const leafGutter = leafRow?.querySelector("[data-feature-hierarchy-gutter]");

    expect(parentRow?.firstElementChild).toBe(parentGutter);
    expect(leafRow?.firstElementChild).toBe(leafGutter);
    expect(
      within(parentGutter as HTMLElement).getByRole("button", {
        name: "Collapse child sessions",
      }),
    ).toBeInTheDocument();
    expect(leafGutter).toBeEmptyDOMElement();
  });

  it("nests an active handoff child under its active parent", () => {
    vi.mocked(useListFeatures).mockReturnValueOnce({
      data: [
        mockFeatures[0],
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "handoff" },
      ],
    } as ReturnType<typeof useListFeatures>);

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    const childRow = screen.getByText("Feature Two").closest("[role=button]");
    expect(childRow?.closest("[data-feature-subtree-children='1']")).not.toBeNull();
  });

  it("renders an active child flat when its parent is archived", () => {
    vi.mocked(useListFeatures).mockReturnValueOnce({
      data: [
        { ...mockFeatures[0], status: "archived" },
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
      ],
    } as ReturnType<typeof useListFeatures>);

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    const childRow = screen.getByText("Feature Two").closest("[role=button]");
    expect(childRow?.closest("[data-feature-subtree-children]")).toBeNull();
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
  });

  it("renders an archived child only as a flat archived feature", async () => {
    const user = userEvent.setup();
    vi.mocked(useListFeatures).mockReturnValueOnce({
      data: [
        mockFeatures[0],
        {
          ...mockFeatures[1],
          status: "archived",
          spawned_by_feature_id: 1,
          spawn_link_type: "spawned",
        },
      ],
    } as ReturnType<typeof useListFeatures>);

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    expect(screen.getByText("Feature One")).toBeInTheDocument();
    expect(screen.queryByText("Feature Two")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /archived \(1\)/i }));
    const archivedChild = screen.getByText("Feature Two").closest("[role=button]");
    expect(archivedChild?.closest("[data-feature-subtree-children]")).toBeNull();
  });

  it("excludes pinned features from the project list (they render in the global Pinned section)", () => {
    vi.mocked(useListFeatures).mockReturnValueOnce({
      data: [{ ...mockFeatures[0], is_pinned: true }, mockFeatures[1], mockFeatures[2]],
    } as ReturnType<typeof useListFeatures>);
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    // No per-project "Pinned" header anymore, and the pinned row is pulled out
    // of this project's list — it surfaces in `SidebarPinnedConversations`.
    expect(screen.queryByText("Pinned")).not.toBeInTheDocument();
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
    expect(screen.getByText("Feature Two")).toBeInTheDocument();
    expect(screen.getByText("Session One")).toBeInTheDocument();
  });

  it("pins a feature when its pin button is clicked", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    const row = screen.getByText("Feature One").closest("[role=button]");
    if (!row) throw new Error("row not found");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Pin" }));
    expect(mockUpdatePinned).toHaveBeenCalledWith({ id: 1, data: { pinned: true } });
  });

  it("highlights active feature", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );
    // Feature One should have active styling
    const featureEl = screen.getByText("Feature One").closest("[role=button]");
    expect(featureEl).toHaveClass("bg-sidebar-accent");
  });

  it("only lets the active feature hold season-mode snow", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );
    const active = screen.getByText("Feature One").closest("[role=button]");
    expect(active).toHaveAttribute("data-season-surface", "feature-1");
    expect(active).not.toHaveAttribute("data-season-inert");

    // The other rows stay snow surfaces by name but are inert: no snow stays on them.
    const inactive = screen.getByText("Feature Two").closest("[role=button]");
    expect(inactive).toHaveAttribute("data-season-surface", "feature-2");
    expect(inactive).toHaveAttribute("data-season-inert");
  });

  it("navigates to feature on click", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    await user.click(screen.getByText("Feature One"));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
      }),
    );
  });

  it("passes the currently focused tab when navigating to another feature", async () => {
    const user = userEvent.setup();
    useFeatureLayoutStore.getState().setState(1, {
      version: 1,
      splitRoot: {
        type: "leaf",
        id: ROOT_LEAF_ID,
        tabIds: ["agent", "terminal", "git", "editor"],
        activeTabId: "terminal",
      },
      focusedPaneId: ROOT_LEAF_ID,
      appliedLayoutId: null,
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );

    await user.click(screen.getByText("Feature Two"));

    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ focusTab: "terminal" }),
      }),
    );
  });

  it("calls onSelectFeature when feature clicked", async () => {
    const user = userEvent.setup();
    const onSelectFeature = vi.fn();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={onSelectFeature}
      />,
    );
    await user.click(screen.getByText("Feature One"));
    expect(onSelectFeature).toHaveBeenCalledWith(1);
  });

  it("does not render auto-rename controls in the sidebar", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Auto-rename" })).not.toBeInTheDocument();
  });

  it("renders per-feature shell and browser indicators when counts are nonzero", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("2 shell commands running")).toBeInTheDocument();
    expect(screen.getByLabelText("3 browser tabs open")).toBeInTheDocument();
    expect(screen.queryByLabelText("0 shell commands running")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("0 browser tabs open")).not.toBeInTheDocument();
  });

  it("hides stale Git counts and forge errors even after the active row changes", () => {
    mockUseGetStats.mockReturnValue({ data: { insertions: 7, deletions: 4 } });
    usePrStatusStore.getState().setStatus({
      feature_id: 1,
      fetched_at: 1,
      setup_required: false,
      error: "Old forge failure",
      ci: null,
      pr: null,
    });
    onTestFinished(() => {
      mockBranch.mockReset();
      usePrStatusStore.setState(usePrStatusStore.getInitialState());
    });
    const list = (activeFeatureId: number) => (
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={activeFeatureId}
        onSelectFeature={vi.fn()}
      />
    );
    const { rerender } = render(list(1));
    expect(screen.getByLabelText(/Old forge failure/)).toBeInTheDocument();
    expect(screen.getAllByText("+7").length).toBeGreaterThan(0);
    mockBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    rerender(list(2));
    expect(screen.queryByLabelText(/Old forge failure/)).not.toBeInTheDocument();
    const row = screen.getByText("Feature One").closest("[role=button]");
    expect(row?.textContent).not.toContain("+7");
  });

  it("places activity indicators directly after numstats on the second metadata line", () => {
    mockUseGetStats.mockImplementation((params: { feature_id: number }) => ({
      data: params.feature_id === 1 ? { insertions: 7, deletions: 4 } : undefined,
    }));
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    const row = screen.getByText("Feature One").closest("[role=button]");
    if (!row) throw new Error("Feature One row not found");

    const metaLine = row.querySelector("[data-feature-meta-line]");
    const indicators = row.querySelector("[data-feature-activity-indicators]");

    expect(metaLine).not.toBeNull();
    expect(indicators).not.toBeNull();
    expect(indicators).not.toHaveClass("ml-auto");
    expect(indicators?.previousElementSibling?.textContent).toContain("+7");
    expect(indicators?.previousElementSibling?.textContent).toContain("-4");
    expect(indicators?.contains(screen.getByLabelText("2 shell commands running"))).toBe(true);
    expect(indicators?.contains(screen.getByLabelText("3 browser tabs open"))).toBe(true);
  });

  it("renders status badges for features", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    // Features with different statuses render without crashing
    expect(screen.getByText("Feature Two")).toBeInTheDocument();
  });

  it("renders feature labels in the sidebar metadata line", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    expect(screen.getByText("Review")).toBeInTheDocument();
    expect(screen.getByText("Blocked")).toBeInTheDocument();
  });

  it("opens the label editor popover from the context menu and saves with Enter", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");
    const input = screen.getByDisplayValue("Review");
    await user.clear(input);
    await user.type(input, "QA{Enter}");

    expect(mockUpdateLabel).toHaveBeenCalledWith({ id: 1, data: { label: "QA" } });
    expect(screen.queryByText("Set feature label")).not.toBeInTheDocument();
  });

  it("suggests labels that only archived conversations use, without listing those", async () => {
    const user = userEvent.setup();
    mockListFeatureLabels.mockReturnValue({
      data: ["Blocked", "Shipped"],
      isLoading: false,
      error: null,
    });
    vi.mocked(useListFeatures).mockClear();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(mockListFeatureLabels).not.toHaveBeenCalled();

    await openLabelEditor(user, "Feature One");

    expect(mockListFeatureLabels).toHaveBeenLastCalledWith({ project_id: 1 }, expect.anything());
    await user.clear(screen.getByDisplayValue("Review"));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Blocked",
      "Shipped",
    ]);

    await user.click(screen.getByRole("option", { name: "Shipped" }));
    expect(mockUpdateLabel).toHaveBeenCalledWith({ id: 1, data: { label: "Shipped" } });
    for (const [params, options] of vi.mocked(useListFeatures).mock.calls) {
      expect(params?.include_archived).not.toBe(true);
      if (params?.archived_only) expect(options?.query?.enabled).toBe(false);
    }
  });

  it("selects the current label when the editor opens, so typing replaces it", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");
    const input = screen.getByDisplayValue<HTMLInputElement>("Review");
    await waitFor(() => expect(input).toHaveFocus());
    await waitFor(() =>
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, "Review".length]),
    );

    await user.keyboard("QA{Enter}");
    expect(mockUpdateLabel).toHaveBeenCalledWith({ id: 1, data: { label: "QA" } });
  });

  it("shows that the label suggestions are loading", async () => {
    const user = userEvent.setup();
    mockListFeatureLabels.mockReturnValue({ data: undefined, isLoading: true, error: null });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");

    expect(screen.getByText("Loading existing labels…")).toBeInTheDocument();
  });

  it("keeps the labels it has when refreshing them failed, and says so", async () => {
    const user = userEvent.setup();
    mockListFeatureLabels.mockReturnValue({
      data: ["Review"],
      isLoading: false,
      error: new Error("Service unreachable"),
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");

    expect(screen.getByRole("alert")).toHaveTextContent("Service unreachable");
    expect(screen.getByRole("option", { name: "Review" })).toBeInTheDocument();
  });

  it("opens the active feature label editor with Cmd+Shift+L", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );

    fireEvent.keyDown(window, { code: "KeyL", key: "L", metaKey: true, shiftKey: true });

    expect(screen.getByText("Set feature label")).toBeInTheDocument();
  });

  it("does not save when the label is unchanged", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");
    await waitFor(() => expect(screen.getByDisplayValue("Review")).toHaveFocus());
    await user.keyboard("{Enter}");

    expect(mockUpdateLabel).not.toHaveBeenCalled();
    expect(screen.queryByText("Set feature label")).not.toBeInTheDocument();
  });

  it("opens the label editor popover from the context menu", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );

    const featureRow = screen.getByText("Feature One").closest("[role=button]");
    expect(featureRow).not.toBeNull();
    fireEvent.contextMenu(featureRow as HTMLElement);
    await user.click(await screen.findByText("Set label"));

    expect(screen.getByText("Set feature label")).toBeInTheDocument();
  });

  it("copies feature branch, worktree path, and title from the feature context menu", async () => {
    const user = userEvent.setup();
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          worktree_path: "/test/wt/feature-one",
          worktree_branch: "feature/one",
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
      ],
    });

    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );

    const featureRow = screen.getByText("Feature One").closest("[role=button]");
    expect(featureRow).not.toBeNull();

    fireEvent.contextMenu(featureRow as HTMLElement);
    const copyBranch = await screen.findByRole("menuitem", { name: /Copy branch/i });
    expect(copyBranch).not.toHaveAttribute("aria-disabled", "true");
    await user.click(copyBranch);
    await waitFor(() =>
      expect(mockCopyToClipboard).toHaveBeenLastCalledWith("feature/one", "Branch copied"),
    );

    fireEvent.contextMenu(featureRow as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: /Copy worktree path/i }));
    await waitFor(() =>
      expect(mockCopyToClipboard).toHaveBeenLastCalledWith(
        "/test/wt/feature-one",
        "Worktree path copied",
      ),
    );

    fireEvent.contextMenu(featureRow as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: /Copy feature title/i }));
    await waitFor(() =>
      expect(mockCopyToClipboard).toHaveBeenLastCalledWith("Feature One", "Feature title copied"),
    );
  });

  it("disables branch and worktree path copy actions when the feature has no worktree", () => {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );

    const featureRow = screen.getByText("Feature Two").closest("[role=button]");
    expect(featureRow).not.toBeNull();
    fireEvent.contextMenu(featureRow as HTMLElement);

    expect(screen.getByRole("menuitem", { name: /Copy branch/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: /Copy worktree path/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: /Copy feature title/i })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("does not navigate when typing spaces in the label editor", async () => {
    const user = userEvent.setup();
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );

    await openLabelEditor(user, "Feature One");
    const callsBeforeTyping = mockNavigate.mock.calls.length;
    const input = screen.getByDisplayValue("Review");
    await user.clear(input);
    await user.type(input, "In progress");

    expect(mockNavigate).toHaveBeenCalledTimes(callsBeforeTyping);
  });

  it("groups active features that share a non-main worktree (>= 2 features)", () => {
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        // Two features share the same non-main worktree -> should group.
        {
          feature_id: 1,
          worktree_path: "/test/wt/shared",
          worktree_branch: "feature/shared",
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
        {
          feature_id: 2,
          worktree_path: "/test/wt/shared",
          worktree_branch: "feature/shared",
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
        // Singleton non-main worktree -> stays flat, no header.
        {
          feature_id: 3,
          worktree_path: "/test/wt/solo",
          worktree_branch: "feature/solo",
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
      ],
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(screen.getByText("feature/shared")).toBeInTheDocument();
    expect(screen.getByText("(2)")).toBeInTheDocument();
    // Singleton worktree branch is NOT used as a group header.
    expect(screen.queryByText("feature/solo")).not.toBeInTheDocument();
  });

  it("does not group features in the main worktree", () => {
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        // Both features point at the project path (main worktree) -> no group.
        {
          feature_id: 1,
          worktree_path: "/test/path",
          worktree_branch: "main",
          is_default_branch: true,
          is_main_worktree: true,
          live: true,
        },
        {
          feature_id: 2,
          worktree_path: "/test/path",
          worktree_branch: "main",
          is_default_branch: true,
          is_main_worktree: true,
          live: true,
        },
      ],
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(screen.queryByText("main")).not.toBeInTheDocument();
    expect(screen.queryByText("(2)")).not.toBeInTheDocument();
  });

  it("falls back to the worktree path basename when branch is missing", () => {
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          worktree_path: "/test/wt/my-branch-dir",
          worktree_branch: null,
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
        {
          feature_id: 2,
          worktree_path: "/test/wt/my-branch-dir",
          worktree_branch: null,
          is_default_branch: false,
          is_main_worktree: false,
          live: true,
        },
      ],
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(screen.getByText("my-branch-dir")).toBeInTheDocument();
  });

  it("ignores row keyboard navigation from interactive descendants", () => {
    const input = document.createElement("input");
    const textbox = document.createElement("div");
    const plainRowTarget = document.createElement("div");
    textbox.setAttribute("role", "textbox");

    expect(shouldIgnoreFeatureRowKeyDown(input)).toBe(true);
    expect(shouldIgnoreFeatureRowKeyDown(textbox)).toBe(true);
    expect(shouldIgnoreFeatureRowKeyDown(plainRowTarget)).toBe(false);
  });
});

describe("ProjectFeatures manual reordering", () => {
  const rowOf = (title: string): HTMLElement => {
    const row = screen.getByText(title).closest<HTMLElement>("[role=button]");
    if (!row) throw new Error(`Row not found: ${title}`);
    return row;
  };
  const dataTransfer = () =>
    ({
      setData: vi.fn(),
      setDragImage: vi.fn(),
      effectAllowed: "",
      dropEffect: "",
    }) as unknown as DataTransfer;
  /** Over the lower half of a 20px row; happy-dom drops `clientY` from the init. */
  const dragOver = (row: HTMLElement, transfer: DataTransfer): boolean => {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ top: 0, height: 20 } as DOMRect);
    const event = createEvent.dragOver(row, { dataTransfer: transfer });
    Object.defineProperty(event, "clientY", { value: 15 });
    return fireEvent(row, event);
  };

  beforeEach(() => {
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never" },
    });
    resetPersistedIdSets();
    mockMoveConversation.mockClear();
    mockListFeatureWorktrees.mockReturnValue({ data: [] });
    const hierarchy = {
      data: [
        mockFeatures[0],
        { ...mockFeatures[1], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
        { ...mockFeatures[2], spawned_by_feature_id: 1, spawn_link_type: "spawned" },
        { ...mockFeatures[3], status: "active", title: "Other Root" },
      ],
    } as ReturnType<typeof useListFeatures>;
    vi.mocked(useListFeatures).mockReturnValue(hierarchy);
    onTestFinished(() => {
      vi.mocked(useListFeatures).mockImplementation(
        () => ({ data: mockFeatures }) as ReturnType<typeof useListFeatures>,
      );
    });
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
  });

  it("drops a root among the project's roots", () => {
    const transfer = dataTransfer();
    fireEvent.dragStart(rowOf("Feature One"), { dataTransfer: transfer });
    expect(dragOver(rowOf("Other Root"), transfer)).toBe(false);
    fireEvent.drop(rowOf("Other Root"), { dataTransfer: transfer });
    expect(mockMoveConversation).toHaveBeenCalledWith([1, 4], 1, {
      targetId: 4,
      position: "after",
    });
  });

  it("keeps a child among its parent's children", () => {
    const transfer = dataTransfer();
    fireEvent.dragStart(rowOf("Feature Two"), { dataTransfer: transfer });
    // Another root refuses it: a child never leaves its parent.
    expect(dragOver(rowOf("Other Root"), transfer)).toBe(true);
    fireEvent.drop(rowOf("Other Root"), { dataTransfer: transfer });
    expect(mockMoveConversation).not.toHaveBeenCalled();

    fireEvent.dragStart(rowOf("Feature Two"), { dataTransfer: transfer });
    expect(dragOver(rowOf("Session One"), transfer)).toBe(false);
    fireEvent.drop(rowOf("Session One"), { dataTransfer: transfer });
    expect(mockMoveConversation).toHaveBeenCalledWith([2, 3], 2, {
      targetId: 3,
      position: "after",
    });
  });
});

describe("ProjectFeatures on the phone layout", () => {
  beforeEach(() => {
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never" },
    });
    mockUpdatePinned.mockClear();
    mockNavigate.mockClear();
    formFactor.phone = true;
    formFactor.touch = true;
    onTestFinished(() => {
      formFactor.phone = false;
      formFactor.touch = false;
    });
  });

  function renderList() {
    render(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={null}
        onSelectFeature={vi.fn()}
      />,
    );
    const row = screen.getByText("Feature One").closest("[role=button]");
    if (!(row instanceof HTMLElement)) throw new Error("row not found");
    return row;
  }

  function swipeLeft(row: HTMLElement): void {
    const at = (clientX: number) => ({ touches: [{ clientX, clientY: 100 }] });
    fireEvent.touchStart(row, at(250));
    fireEvent.touchMove(row, at(235));
    fireEvent.touchMove(row, at(130));
    fireEvent.touchEnd(row, { touches: [] });
  }

  it("gives the title the row: Pin and Archive move to the swipe tray", () => {
    const row = renderList();
    expect(row.querySelector(".sidebar-row-actions")).toBeNull();
    const tray = row.querySelector("[data-row-swipe-tray]");
    if (!(tray instanceof HTMLElement)) throw new Error("tray not found");
    // Each action names the conversation it acts on.
    expect(within(tray).getByRole("button", { name: "Pin “Feature One”" })).toBeInTheDocument();
    expect(within(tray).getByRole("button", { name: "Archive “Feature One”" })).toBeInTheDocument();
    expect(row).toHaveAttribute("data-row-swipe-row");
  });

  it("reveals the tray on a left swipe and pins through the same write as desktop", async () => {
    const row = renderList();
    swipeLeft(row);
    const tray = row.querySelector<HTMLElement>("[data-row-swipe-tray]");
    expect(tray?.style.getPropertyValue("--row-swipe-x")).toBe("112px");
    fireEvent.click(within(row).getByRole("button", { name: "Pin “Feature One”" }));
    expect(mockUpdatePinned).toHaveBeenCalledWith({ id: 1, data: { pinned: true } });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("archives through the archive dialog", async () => {
    const row = renderList();
    swipeLeft(row);
    fireEvent.click(within(row).getByRole("button", { name: "Archive “Feature One”" }));
    expect(await screen.findByText("Archive session?")).toBeInTheDocument();
  });

  it("keeps the hover actions in a narrow window driven by a mouse", () => {
    formFactor.touch = false;
    const row = renderList();
    expect(row.querySelector(".sidebar-row-actions")).not.toBeNull();
    expect(row.querySelector("[data-row-swipe-tray]")).toBeNull();
    expect(row).not.toHaveAttribute("data-row-swipe-row");
  });

  it("keeps desktop rows as they were: hover actions, no tray", () => {
    formFactor.phone = false;
    const row = renderList();
    expect(row.querySelector(".sidebar-row-actions")).not.toBeNull();
    expect(row.querySelector("[data-row-swipe-tray]")).toBeNull();
    expect(row).not.toHaveAttribute("data-row-swipe-row");
  });
});
