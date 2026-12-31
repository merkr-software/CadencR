import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen, waitFor } from "@/test-utils";
import {
  noPluginIndicators,
  renderWithQueries,
  seedQuery,
} from "@/test-fixtures/render-with-queries";
import { RootOverlays, type ConfirmFeatureAction } from "@/components/RootOverlays";
import { FEATURE_WORKTREES_STALE_MS } from "@/lib/sidebar-queries";
import {
  getGetProjectSettingsQueryKey,
  type Feature,
  type FeatureWorktreeInfo,
  type Setting,
} from "@/api/generated";

const features: Feature[] = [
  {
    id: 1,
    uuid: "feature-uuid-1",
    title: "Feature One",
    status: "active",
    type: "ws-session",
    project_id: 1,
    is_pinned: false,
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 2,
    uuid: "feature-uuid-2",
    title: "Feature Two",
    status: "active",
    type: "ws-session",
    project_id: 1,
    is_pinned: false,
    created_at: "2026-01-02T00:00:00Z",
  },
];

const render = renderWithQueries(noPluginIndicators, (client) => {
  seedQuery<Setting[]>(client, getGetProjectSettingsQueryKey(features[0].project_id), [
    { key: "destroy_worktree", value: "docker compose down" },
  ]);
});

const { mockListFeatureWorktrees, routeIds } = vi.hoisted(() => ({
  mockListFeatureWorktrees: vi.fn(),
  routeIds: { projectId: 1, featureId: 2 },
}));

// The overlays read the open conversation from the route themselves.
vi.mock("@/hooks/useRouteFeatureIds", () => ({
  useRouteFeatureIds: () => routeIds,
  useRouteProjectId: () => routeIds.projectId,
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureArchivePreview: vi.fn(() => ({
    data: { parent_ids: [], descendant_ids: [], has_relations: false },
    isLoading: false,
    error: null,
  })),
  useListFeatureWorktrees: mockListFeatureWorktrees,
  useCheckBranchDelete: vi.fn(() => ({
    data: { branch: "feature/one", target_branch: "main", merged: true },
    isLoading: false,
  })),
  useGetGitStatus: vi.fn(() => ({ data: undefined, isLoading: false })),
  useListFeatureActivity: vi.fn(() => ({ data: [] })),
}));

vi.mock("@/components/CommandPalette", () => ({
  CommandPalette: () => null,
}));

vi.mock("@/components/KeyboardShortcutsModal", () => ({
  KeyboardShortcutsModal: () => null,
}));

vi.mock("@/components/editor/PluginEditorPresenceKeeper", () => ({
  PluginEditorPresenceKeeper: () => null,
}));
vi.mock("@/components/plugin-tabs/PluginTabPresenceKeeper", () => ({
  PluginTabPresenceKeeper: () => null,
}));

vi.mock("@/components/UnifiedAgentsShortcut", () => ({
  UnifiedAgentsShortcut: () => null,
}));

vi.mock("@/components/LaunchDialogs", () => ({
  LaunchDialogs: () => null,
}));

vi.mock("@/components/theme/ThemeDrawer", () => ({
  ThemeDrawer: () => null,
}));

vi.mock("@/components/season/SeasonEffects", () => ({
  SeasonEffects: () => null,
}));

vi.mock("@/components/ArchiveCleanupNotices", () => ({
  ArchiveCleanupNotices: () => null,
}));

vi.mock("@/components/ArchiveCleanupDialog", () => ({
  ArchiveCleanupDialog: () => null,
}));

vi.mock("@/lib/toast", () => ({
  Toaster: () => null,
  toast: {
    promise: vi.fn((promise: Promise<unknown>) => promise),
  },
}));

function renderRootOverlays(
  confirmAction: ConfirmFeatureAction,
  onArchiveFeature = vi.fn().mockResolvedValue({ archived_ids: [1] }),
  activeProjectId = 1,
) {
  routeIds.projectId = activeProjectId;
  render(
    <RootOverlays
      commandPaletteOpen={false}
      setCommandPaletteOpen={vi.fn()}
      confirmAction={confirmAction}
      setConfirmAction={vi.fn()}
      onArchiveFeature={onArchiveFeature}
      onDeleteFeature={vi.fn()}
      appClose={{ request: null, agents: [], cancel: vi.fn(), close: vi.fn() }}
    />,
  );
  return onArchiveFeature;
}

describe("RootOverlays", () => {
  beforeEach(() => {
    mockListFeatureWorktrees.mockClear();
    mockListFeatureWorktrees.mockReturnValue({ data: [] });
  });

  it("confirms the feature id that opened the archive dialog, not the active route", async () => {
    const user = userEvent.setup();
    const onArchiveFeature = renderRootOverlays({ action: "archive", feature: features[0] });

    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchiveFeature).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ include_parent: false, include_descendants: false }),
    );
  });

  it("hides worktree removal when archiving a feature attached to the main worktree", () => {
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          live: true,
          worktree_path: "/repo",
          worktree_branch: "main",
          is_default_branch: true,
          is_main_worktree: true,
          directory_exists: true,
          branch_exists: true,
        } satisfies FeatureWorktreeInfo,
      ],
    });

    renderRootOverlays({ action: "archive", feature: features[0] });

    expect(screen.queryByText("Remove worktree")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove branch")).not.toBeInTheDocument();
  });

  it("hides worktree removal when archiving a feature without worktree metadata", () => {
    mockListFeatureWorktrees.mockReturnValue({ data: [] });

    renderRootOverlays({ action: "archive", feature: features[0] });

    expect(screen.queryByText("Remove worktree")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove branch")).not.toBeInTheDocument();
  });

  it("sends the cleanup with the confirmed feature after the active route changes", async () => {
    const user = userEvent.setup();
    mockListFeatureWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          live: true,
          worktree_path: "/repo/feature",
          worktree_branch: "feature/one",
          is_default_branch: false,
          is_main_worktree: false,
          directory_exists: true,
          branch_exists: true,
        } satisfies FeatureWorktreeInfo,
      ],
    });
    const onArchive = vi.fn().mockResolvedValue({ archived_ids: [1], cleanup: {} });
    renderRootOverlays({ action: "archive", feature: features[0] }, onArchive, 2);
    expect(mockListFeatureWorktrees).toHaveBeenLastCalledWith(
      { project_id: 1 },
      { query: { enabled: true, staleTime: FEATURE_WORKTREES_STALE_MS } },
    );
    expect(
      screen.getByText(/run the project's destroy commands inside the worktree first/i),
    ).toBeInTheDocument();
    await user.click(screen.getByText("Remove worktree"));
    await user.click(screen.getByRole("button", { name: /archive/i }));
    await waitFor(() =>
      expect(onArchive).toHaveBeenCalledWith(1, expect.objectContaining({ remove_worktree: true })),
    );
  });
});
