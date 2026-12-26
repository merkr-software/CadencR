import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { fireEvent, screen, waitFor } from "@/test-utils";
import { ProjectFeatures } from "./ProjectFeatures";
import { resetMockIds } from "@/test-fixtures";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { resetPersistedIdSets } from "@/test/persisted-id-set-mock";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import {
  noPluginIndicators,
  renderWithQueries,
  seedQuery,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { getListArchiveCleanupsQueryKey } from "@/api/generated";

const render = renderWithQueries(noPluginIndicators, (client) =>
  seedQuery(client, getListArchiveCleanupsQueryKey(), []),
);
beforeEach(rejectApiRequests);

// The mesh rows (launch queue, other machines' projects) have their own tests.
vi.mock("@/components/QueuedLaunchRows", () => ({ QueuedLaunchRows: () => null }));
vi.mock("@/components/SidebarRemoteProjects", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RemoteProjectRows: () => null,
}));

vi.mock("@/hooks/useFeatureRowSummary", () => ({ useFeatureRowSummary: () => undefined }));
vi.mock("@/hooks/useRouteFeatureIds", () => ({ useIsRouteFeature: () => false }));
vi.mock("@/hooks/usePersistedIdSet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/persisted-id-set-mock")),
}));

const mockNavigate = vi.fn();
const mockUpdateStatus = vi.fn();
const mockArchive = vi.fn();
const mockDelete = vi.fn();
const mockDisconnectSession = vi.fn();
const { mockUseIsFeatureEmpty, mockUseArchivePreview } = vi.hoisted(() => ({
  mockUseIsFeatureEmpty: vi.fn(),
  mockUseArchivePreview: vi.fn(),
}));

interface MockUpdateStatusVariables {
  id: number;
  data: { status: "active" | "archived" };
}

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}));

const defaultMockFeatures = [
  {
    id: 1,
    title: "Feature One",
    status: "active",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 2,
    title: "Archived Session",
    status: "archived",
    type: "ws-session",
    project_id: 1,
    created_at: "2026-01-02T00:00:00Z",
  },
];

let currentMockFeatures = defaultMockFeatures;

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  FeatureStatus: { active: "active", archived: "archived" },
  useArchiveFeature: vi.fn(
    (opts?: {
      mutation?: {
        onMutate?: (variables: { id: number }) => unknown;
        onSuccess?: (
          data: { archived_ids: number[]; cleanup: object },
          variables: { id: number },
          context: unknown,
        ) => void;
      };
    }) => ({
      // The service answers after the dialog closed, as in the app.
      mutate: (variables: { id: number }) => {
        mockArchive(variables.id);
        const context = opts?.mutation?.onMutate?.(variables);
        queueMicrotask(() =>
          opts?.mutation?.onSuccess?.(
            { archived_ids: [variables.id], cleanup: {} },
            variables,
            context,
          ),
        );
      },
    }),
  ),
  useGetFeatureArchivePreview: mockUseArchivePreview,
  useGetArchivedFeatureCount: vi.fn(() => ({ data: undefined })),
  useListFeatures: vi.fn(() => ({ data: currentMockFeatures })),
  useListFeaturePorts: vi.fn(() => ({ data: [], error: null })),
  useListFeatureActivity: vi.fn(() => ({ data: [], error: null })),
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
  useUpdateFeaturePinned: vi.fn(() => ({ mutate: vi.fn() })),
  useDeleteFeature: vi.fn(
    (opts?: { mutation?: { onSuccess?: (data: unknown, variables: { id: number }) => void } }) => ({
      mutateAsync: async (data: { id: number }) => {
        mockDelete(data);
        opts?.mutation?.onSuccess?.({}, data);
      },
    }),
  ),
  useUpdateFeatureLabel: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useDeleteWorktree: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useDeleteFeatureBranch: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useKillTerminalSessions: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useCheckBranchDelete: vi.fn(() => ({
    data: { branch: "feature/a", target_branch: "main", merged: true },
    isLoading: false,
  })),
  useIsFeatureEmpty: mockUseIsFeatureEmpty,
  useGetGitStatus: vi.fn(() => ({ data: undefined, isLoading: false })),
  useListProjectWorktrees: vi.fn(() => ({ data: [] })),
  useListFeatureWorktrees: vi.fn(() => ({ data: [] })),
  useGetBranch: () => ({ data: { has_git: true, branch: "main" } }),
  useGetStats: vi.fn(() => ({ data: undefined })),
  getListFeaturesQueryKey: vi.fn((id: number) => ["features", "list", id]),
  getGetFeatureQueryKey: vi.fn((id: number) => ["features", "detail", id]),
  getGetFeatureSettingsQueryKey: vi.fn((id: number) => ["features", "settings", id]),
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

function renderProjectFeatures(activeFeatureId: number | null = null) {
  return render(
    <ProjectFeatures
      projectId={1}
      projectPath="/test/path"
      activeFeatureId={activeFeatureId}
      onSelectFeature={vi.fn()}
    />,
  );
}

function openFeatureContextMenu(featureTitle: string): void {
  const featureRow = screen.getByText(featureTitle).closest("[role=button]");
  expect(featureRow).not.toBeNull();
  fireEvent.contextMenu(featureRow as HTMLElement);
}

describe("ProjectFeatures archived section", () => {
  beforeEach(() => {
    // Fixture dates are fixed in the past: keep every conversation out of "Dormant".
    currentMockFeatures = defaultMockFeatures;
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never" },
    });
    resetPersistedIdSets();
    resetMockIds();
    mockNavigate.mockClear();
    mockUpdateStatus.mockClear();
    mockArchive.mockClear();
    mockDelete.mockClear();
    mockDisconnectSession.mockClear();
    mockUseIsFeatureEmpty.mockReturnValue({
      data: { empty: false },
      isLoading: false,
      isFetching: false,
      error: null,
    });
    mockUseArchivePreview.mockReturnValue({
      data: { parent_ids: [], descendant_ids: [], has_relations: false },
      isLoading: false,
      isFetching: false,
      error: null,
    });
    useFeatureLayoutStore.setState({ features: {} });
  });

  it("renders archived sessions collapsed behind the existing sidebar trigger", () => {
    renderProjectFeatures();

    const archivedButton = screen.getByRole("button", { name: /archived \(1\)/i });

    expect(screen.queryByText("Archived Session")).not.toBeInTheDocument();
    expect(archivedButton).toHaveClass("text-muted-foreground");
    expect(archivedButton).not.toHaveClass("bg-muted/60");
  });

  it("expands archived sessions when the archived section is clicked", async () => {
    const user = userEvent.setup();
    renderProjectFeatures();

    await user.click(screen.getByRole("button", { name: /archived \(1\)/i }));

    expect(screen.getByText("Archived Session")).toBeInTheDocument();
  });

  it("auto-expands the archived section for the active archived session", () => {
    renderProjectFeatures(2);

    expect(screen.getByText("Archived Session")).toBeInTheDocument();
  });

  it("shows only archive confirmation when archiving a feature without worktree metadata", async () => {
    const user = userEvent.setup();
    renderProjectFeatures();

    const featureRow = screen.getByText("Feature One").closest("[role=button]");
    expect(featureRow).not.toBeNull();
    fireEvent.contextMenu(featureRow as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

    expect(screen.queryByText("Remove worktree")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove branch")).not.toBeInTheDocument();
  });

  it("shows delete confirmation when archiving an active session with no agent messages", async () => {
    const user = userEvent.setup();
    mockUseIsFeatureEmpty.mockReturnValue({
      data: { empty: true },
      isLoading: false,
      isFetching: false,
      error: null,
    });
    renderProjectFeatures();

    const featureRow = screen.getByText("Feature One").closest("[role=button]");
    expect(featureRow).not.toBeNull();
    fireEvent.contextMenu(featureRow as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

    expect(screen.getByText("Delete session?")).toBeInTheDocument();
    expect(screen.queryByText("Archive session?")).not.toBeInTheDocument();
  });

  it("archives an empty linked conversation instead of deleting it", async () => {
    const user = userEvent.setup();
    mockUseIsFeatureEmpty.mockReturnValue({
      data: { empty: true },
      isLoading: false,
      isFetching: false,
      error: null,
    });
    mockUseArchivePreview.mockReturnValue({
      data: { parent_ids: [], descendant_ids: [], has_relations: true },
      isLoading: false,
      isFetching: false,
      error: null,
    });
    renderProjectFeatures();

    openFeatureContextMenu("Feature One");
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

    expect(screen.getByText("Archive session?")).toBeInTheDocument();
    expect(screen.queryByText("Delete session?")).not.toBeInTheDocument();
  });

  it("leaves the active chat route without expanding archived when archiving the current session", async () => {
    const user = userEvent.setup();
    const { rerender } = renderProjectFeatures(1);

    openFeatureContextMenu("Feature One");
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(mockArchive).toHaveBeenCalledWith(1);
    await waitFor(() => expect(mockDisconnectSession).toHaveBeenCalledWith("ws-feature-1"));
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/",
      search: { projectId: 1 },
    });

    // Simulate the cache flipping Feature One to archived before the route leaves feature 1.
    currentMockFeatures = defaultMockFeatures.map((feature) =>
      feature.id === 1 ? { ...feature, status: "archived" } : feature,
    );
    rerender(
      <ProjectFeatures
        projectId={1}
        projectPath="/test/path"
        activeFeatureId={1}
        onSelectFeature={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /archived \(2\)/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("Archived Session")).not.toBeInTheDocument();
  });

  it("navigates to the next neighbor in the active sidebar sort order when archiving", async () => {
    const user = userEvent.setup();
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never", conversationSort: "title" },
    });
    // Activity order is [Alpha, Zeta, Middle]; Title sort order is [Alpha, Middle, Zeta].
    currentMockFeatures = [
      {
        id: 2,
        title: "Alpha",
        status: "active",
        type: "ws-session",
        project_id: 1,
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 1,
        title: "Zeta",
        status: "active",
        type: "ws-session",
        project_id: 1,
        created_at: "2026-01-02T00:00:00Z",
      },
      {
        id: 3,
        title: "Middle",
        status: "active",
        type: "ws-session",
        project_id: 1,
        created_at: "2026-01-03T00:00:00Z",
      },
    ];
    renderProjectFeatures(2);

    openFeatureContextMenu("Alpha");
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await user.click(screen.getByRole("button", { name: /archive/i }));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({
        to: "/projects/$projectId/features/$featureId",
        params: { projectId: "1", featureId: "3" },
      }),
    );
  });

  it("shows unarchive and delete actions for archived session context menus", async () => {
    renderProjectFeatures(2);

    openFeatureContextMenu("Archived Session");

    expect(await screen.findByRole("menuitem", { name: "Unarchive" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
  });

  it("restores an archived session to active status from the context menu", async () => {
    const user = userEvent.setup();
    renderProjectFeatures(2);

    openFeatureContextMenu("Archived Session");
    await user.click(await screen.findByRole("menuitem", { name: "Unarchive" }));

    expect(mockUpdateStatus).toHaveBeenCalledWith({
      id: 2,
      data: { status: "active" },
    });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("defers loading archived features until the section is expanded", async () => {
    const user = userEvent.setup();
    const { useGetArchivedFeatureCount, useListFeatures } = await import("@/api/generated");
    vi.mocked(useGetArchivedFeatureCount).mockReturnValue({
      data: { count: 1661 },
    } as ReturnType<typeof useGetArchivedFeatureCount>);
    const calls: Array<{ params: unknown; enabled: boolean | undefined }> = [];
    vi.mocked(useListFeatures).mockImplementation(((
      params?: { archived_only?: boolean },
      options?: { query?: { enabled?: boolean } },
    ) => {
      calls.push({ params, enabled: options?.query?.enabled });
      if (params?.archived_only) {
        return { data: undefined, isPending: true, error: null, refetch: vi.fn() };
      }
      return { data: [defaultMockFeatures[0]] };
    }) as unknown as typeof useListFeatures);

    try {
      renderProjectFeatures();
      const archivedButton = screen.getByRole("button", { name: /archived \(1661\)/i });
      expect(archivedButton).toHaveAttribute("aria-expanded", "false");
      expect(
        calls.some(
          (call) =>
            (call.params as { archived_only?: boolean } | undefined)?.archived_only &&
            call.enabled === true,
        ),
      ).toBe(false);

      await user.click(archivedButton);
      expect(
        calls.some(
          (call) =>
            (call.params as { archived_only?: boolean } | undefined)?.archived_only &&
            call.enabled === true,
        ),
      ).toBe(true);
      expect(screen.getByText("Loading archived…")).toBeInTheDocument();
    } finally {
      vi.mocked(useGetArchivedFeatureCount).mockReturnValue({
        data: undefined,
      } as ReturnType<typeof useGetArchivedFeatureCount>);
      vi.mocked(useListFeatures).mockImplementation((() => ({
        data: currentMockFeatures,
      })) as unknown as typeof useListFeatures);
    }
  });
});
