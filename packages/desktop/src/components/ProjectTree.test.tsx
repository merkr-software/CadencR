import { SIDEBAR_VIEWS_KEY, SIDEBAR_ACTIVE_VIEW_KEY } from "@/lib/sidebar-views";
import type { ReactElement } from "react";
import { ShortcutHintsProvider } from "@/hooks/useNavShortcutHints";
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { act, createTestQueryClient, fireEvent, screen } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { ProjectTree } from "./ProjectTree";
import { resetMockIds } from "@/test-fixtures";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { clearProjectAutoExpandSkip, skipProjectAutoExpand } from "@/lib/project-auto-expand";
import { resetPersistedIdSets } from "@/test/persisted-id-set-mock";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import {
  noPluginIndicators,
  renderWithQueries,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const renderWithProviders = renderWithQueries(
  noPluginIndicators,
  unsetSettings(SIDEBAR_VIEWS_KEY, SIDEBAR_ACTIVE_VIEW_KEY),
);
beforeEach(rejectApiRequests);

vi.mock("@/hooks/useFeatureRowSummary", () => ({ useFeatureRowSummary: () => undefined }));
vi.mock("@/hooks/useRouteFeatureIds", () => ({ useIsRouteFeature: () => false }));
vi.mock("@/hooks/usePersistedIdSet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/persisted-id-set-mock")),
}));

// Numeric hints are now owned by Sidebar so pinned and project rows share one registry.
function render(ui: ReactElement) {
  return renderWithProviders(<ShortcutHintsProvider enabled>{ui}</ShortcutHintsProvider>);
}

vi.mock("@/lib/shortcuts/format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shortcuts/format")>()),
  PLATFORM_IS_MAC: true,
}));

const mockNavigate = vi.fn();
const mockCreateProject = vi.fn();
const mockDeleteProject = vi.fn();
const mockCreateFeature = vi.fn();
const mockArchiveProjectSessions = vi.fn();
const mockProjectSettingsDialog = vi.hoisted(() => vi.fn(() => null));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}));

// Keep the workspace-settings plumbing (useSetting → useGetWorkspaceSetting)
// out of the ProjectTree render tree; the per-project onboarding modal is exercised
// in project-onboarding.test.ts.
vi.mock("@/lib/project-onboarding", () => ({
  useNewProjectOnboarding: () => ({
    onboardingProject: null,
    maybeOnboard: vi.fn(),
    close: vi.fn(),
  }),
  useProjectOnboardingDismissed: () => ({
    dismissed: false,
    setDismissed: vi.fn(),
    isLoading: false,
  }),
}));

vi.mock("../api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/generated")>()),
  // The mesh launch queue (QueuedLaunchRows) is read under every project.
  useListLaunches: vi.fn(() => ({ data: [], error: null, refetch: vi.fn(), isFetching: false })),
  useArchiveFeature: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useArchiveProjectSessions: vi.fn(() => ({
    mutateAsync: mockArchiveProjectSessions,
    isPending: false,
  })),
  useGetFeatureArchivePreview: vi.fn(() => ({
    data: { parent_ids: [], descendant_ids: [], has_relations: false },
    isLoading: false,
    isFetching: false,
    error: null,
  })),
  useListProjects: vi.fn(() => ({
    data: [
      { id: 1, name: "Alpha Project", path: "/alpha", authoring_target: "provider" },
      { id: 2, name: "Beta Project", path: "/beta" },
    ],
  })),
  useCreateProject: vi.fn((opts?: { onSuccess?: () => void }) => ({
    mutate: (data: unknown) => {
      mockCreateProject(data);
      opts?.onSuccess?.();
    },
    isLoading: false,
  })),
  useDeleteProject: vi.fn((opts?: { onSuccess?: () => void }) => ({
    mutate: (data: unknown) => {
      mockDeleteProject(data);
      opts?.onSuccess?.();
    },
  })),
  getListProjectsQueryKey: vi.fn(() => ["projects"]),
  useGetArchivedFeatureCount: () => ({ data: { count: 0 } }),
  useListFeatures: vi.fn(() => ({
    data: [
      {
        id: 10,
        title: "Feature One",
        status: "active",
        type: "ws-session",
        project_id: 1,
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
  })),
  useListFeaturePorts: vi.fn(() => ({ data: [], error: null })),
  useListFeatureActivity: vi.fn(() => ({ data: [], error: null })),
  useCreateFeature: vi.fn((opts?: { onSuccess?: (r: unknown) => void }) => ({
    mutate: (data: unknown) => {
      mockCreateFeature(data);
      opts?.onSuccess?.({ id: 99 });
    },
  })),
  useUpdateFeatureStatus: vi.fn(() => ({ mutate: vi.fn() })),
  useUpdateFeaturePinned: vi.fn(() => ({ mutate: vi.fn() })),
  useDeleteFeature: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useUpdateFeatureLabel: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useDeleteWorktree: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useKillTerminalSessions: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useCheckBranchDelete: vi.fn(() => ({
    data: { branch: "feature/a", target_branch: "main", merged: true },
    isLoading: false,
  })),
  useIsFeatureEmpty: vi.fn(() => ({
    data: { empty: false },
    isLoading: false,
    isFetching: false,
    error: null,
  })),
  useGetGitStatus: vi.fn(() => ({ data: undefined, isLoading: false })),
  getListFeaturesQueryKey: vi.fn((id: number) => ["features", "list", id]),
  getGetFeatureQueryKey: (id: number) => ["features", "detail", id],
  getGetFeatureSettingsQueryKey: (id: number) => ["features", "settings", id],
  useSetProjectSetting: vi.fn(() => ({ mutate: vi.fn() })),
  useListProjectWorktrees: vi.fn(() => ({ data: [] })),
  useListFeatureWorktrees: vi.fn(() => ({ data: [] })),
  useGetStats: vi.fn(() => ({ data: undefined })),
}));

vi.mock("@/stores/ws-session-store", () => ({
  useWsSessionStore: Object.assign(
    vi.fn((selector: (s: { sessions: Record<string, unknown> }) => unknown) =>
      selector({ sessions: {} }),
    ),
    {
      getState: () => ({ sessions: {} }),
      subscribe: () => () => {},
    },
  ),
}));

vi.mock("@/components/ProjectBadge", () => ({
  ProjectBadge: ({ projectId }: { projectId: number }) => {
    const React = require("react");
    return React.createElement("span", { "data-testid": `color-dot-${projectId}` });
  },
}));

// Mock ProjectSettingsDialog
vi.mock("./project-settings/ProjectSettingsDialog", () => ({
  ProjectSettingsDialog: mockProjectSettingsDialog,
}));

function visibleShortcutBadgeTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("[data-nav-shortcut-badge]"))
    .map((badge) => badge.textContent ?? "")
    .filter(Boolean);
}

function mockKeyboardLayout(
  entries: readonly (readonly [string, string])[],
): ReturnType<typeof vi.fn> {
  const getLayoutMap = vi.fn(() => Promise.resolve(new Map(entries)));
  Object.defineProperty(navigator, "keyboard", {
    configurable: true,
    value: {
      getLayoutMap,
    },
  });
  return getLayoutMap;
}

describe("ProjectTree", () => {
  beforeEach(() => {
    // Fixture dates are fixed in the past: keep every conversation out of "Dormant".
    useSidebarConfigStore.setState({
      config: { ...DEFAULT_SIDEBAR_CONFIG, dormantAfter: "never" },
    });
    resetPersistedIdSets();
    resetMockIds();
    mockNavigate.mockClear();
    mockCreateFeature.mockClear();
    clearProjectAutoExpandSkip();
    mockProjectSettingsDialog.mockClear();
    mockArchiveProjectSessions.mockReset();
    mockArchiveProjectSessions.mockResolvedValue({
      archived_ids: [10],
      skipped_pinned: 0,
      skipped_running: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "keyboard");
  });

  it("renders project list", () => {
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getByText("Alpha Project")).toBeInTheDocument();
    expect(screen.getByText("Beta Project")).toBeInTheDocument();
  });

  it("renders color dots for each project", () => {
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getByTestId("color-dot-1")).toBeInTheDocument();
    expect(screen.getByTestId("color-dot-2")).toBeInTheDocument();
  });

  it("renders Projects heading", () => {
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getByText("Projects")).toBeInTheDocument();
  });

  it("shows add project button", () => {
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });

  it("expands active project to show features", () => {
    render(<ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getByText("Feature One")).toBeInTheDocument();
  });

  it("keeps the project of a draft folded until the draft joins it", async () => {
    const queryClient = createTestQueryClient();
    const queryKey = ["/api/features/7"];
    const seed = (status: string) =>
      queryClient.setQueryData(queryKey, { id: 7, project_id: 1, status });
    queryClient.setQueryDefaults(queryKey, { staleTime: Infinity, gcTime: Infinity });
    seed("provisional");
    renderWithProviders(
      <ShortcutHintsProvider enabled>
        <ProjectTree activeProjectId={1} activeFeatureId={7} onSelectFeature={vi.fn()} />
      </ShortcutHintsProvider>,
      { queryClient },
    );
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();

    act(() => void seed("active"));
    expect(await screen.findByText("Feature One")).toBeInTheDocument();
  });

  it("does not auto-expand the active project when navigation came from a pinned row", () => {
    skipProjectAutoExpand(1);
    render(<ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
  });

  it("ignores the skip marker when it targets a different project", () => {
    skipProjectAutoExpand(2);
    render(<ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    expect(screen.getByText("Feature One")).toBeInTheDocument();
  });

  it("auto-expands again once the active project changes away from the skipped one", () => {
    skipProjectAutoExpand(1);
    const { rerender } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
    // The useListFeatures mock returns the same feature for every project, so
    // "Feature One" reappearing means the second project expanded.
    rerender(
      <ShortcutHintsProvider enabled>
        <ProjectTree activeProjectId={2} activeFeatureId={null} onSelectFeature={vi.fn()} />
      </ShortcutHintsProvider>,
    );
    expect(screen.getByText("Feature One")).toBeInTheDocument();
  });

  it("clears the skip marker when the active project becomes null, so returning expands it", () => {
    skipProjectAutoExpand(1);
    const { rerender } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
    // Leaving the project list (e.g. opening Settings) clears the marker.
    rerender(
      <ShortcutHintsProvider enabled>
        <ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />
      </ShortcutHintsProvider>,
    );
    // Returning to the project is an ordinary navigation: it expands again.
    rerender(
      <ShortcutHintsProvider enabled>
        <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />
      </ShortcutHintsProvider>,
    );
    expect(screen.getByText("Feature One")).toBeInTheDocument();
  });

  it("toggles project expansion on click", async () => {
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);
    // Click project button to expand
    await user.click(screen.getByText("Alpha Project"));
    expect(screen.getByText("Feature One")).toBeInTheDocument();
    // Click again to collapse
    await user.click(screen.getByText("Alpha Project"));
    expect(screen.queryByText("Feature One")).not.toBeInTheDocument();
  });

  it("carries project authoring identity into the settings dialog", async () => {
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);

    await user.pointer({ target: screen.getByText("Alpha Project"), keys: "[MouseRight]" });
    await user.click(await screen.findByText("Project Settings"));

    expect(mockProjectSettingsDialog).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, authoringTarget: "provider" }),
      undefined,
    );
  });

  it("hides native views, which would cover a project's menu, until it closes", async () => {
    const setBrowserSuppressed = vi.fn(async () => undefined);
    setDesktopBridgeOverrideForTests({ isElectron: true, setBrowserSuppressed });
    onTestFinished(clearDesktopBridgeOverrideForTests);
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);

    await user.pointer({ target: screen.getByText("Alpha Project"), keys: "[MouseRight]" });
    await screen.findByText("Project Settings");
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(true);

    await user.keyboard("{Escape}");
    expect(screen.queryByText("Project Settings")).not.toBeInTheDocument();
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(false);
  });

  it("uses command-number to activate visible sidebar rows", async () => {
    const onSelectFeature = vi.fn();
    render(
      <ProjectTree
        activeProjectId={null}
        activeFeatureId={null}
        onSelectFeature={onSelectFeature}
      />,
    );

    fireEvent.keyDown(window, { key: "1", metaKey: true });
    expect(screen.getByText("Feature One")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "2", metaKey: true });
    expect(onSelectFeature).toHaveBeenCalledWith(10);
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
        params: { sessionId: "ws-feature-10" },
      }),
    );
  });

  it("uses command-number character keys on layouts where digits require Shift", async () => {
    const getLayoutMap = mockKeyboardLayout([
      ["Digit1", "&"],
      ["Digit2", "é"],
      ["Digit3", '"'],
    ]);
    const onSelectFeature = vi.fn();
    const { container } = render(
      <ProjectTree
        activeProjectId={null}
        activeFeatureId={null}
        onSelectFeature={onSelectFeature}
      />,
    );
    await vi.waitFor(() => expect(getLayoutMap).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    await vi.waitFor(() => expect(visibleShortcutBadgeTexts(container)).toEqual(["&", "é"]));
    fireEvent.keyUp(window, { key: "Meta", metaKey: false });

    fireEvent.keyDown(window, { key: "&", code: "Digit1", metaKey: true });
    expect(screen.getByText("Feature One")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "é", code: "Digit2", metaKey: true });
    expect(onSelectFeature).toHaveBeenCalledWith(10);

    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true, shiftKey: true });
    expect(screen.getByText("Feature One")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "2", code: "Digit2", metaKey: true, shiftKey: true });
    expect(onSelectFeature).toHaveBeenCalledTimes(1);
  });

  it("shows sidebar command hints using the active keyboard layout characters", async () => {
    const getLayoutMap = mockKeyboardLayout([
      ["Digit1", "&"],
      ["Digit2", "é"],
      ["Digit3", '"'],
    ]);
    const { container } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    const badges = (): string[] => visibleShortcutBadgeTexts(container);

    await vi.waitFor(() => expect(getLayoutMap).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });

    await vi.waitFor(() => expect(badges()).toEqual(["&", "é", '"']));
  });

  it("shows visible command-number hints while command is held", () => {
    const { container } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    const badges = (): string[] => visibleShortcutBadgeTexts(container);

    expect(badges()).toEqual([]);

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });

    expect(badges()).toEqual(["1", "2", "3"]);

    fireEvent.keyUp(window, { key: "Meta", metaKey: false });

    expect(badges()).toEqual([]);
  });

  it("hides command-number hints when Cmd+Tab opens the app switcher", () => {
    const { container } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    const badges = (): string[] => visibleShortcutBadgeTexts(container);

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    expect(badges()).toEqual(["1", "2", "3"]);

    fireEvent.keyDown(window, { key: "Tab", metaKey: true });

    expect(badges()).toEqual([]);
  });

  it("clears command-number hints when window focus returns without Meta keyup", () => {
    const { container } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    const badges = (): string[] => visibleShortcutBadgeTexts(container);

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    expect(badges()).toEqual(["1", "2", "3"]);

    fireEvent.focus(window);

    expect(badges()).toEqual([]);
  });

  it("clears stale command-number hints when macOS swallows Meta keyup", () => {
    vi.useFakeTimers();
    const { container } = render(
      <ProjectTree activeProjectId={1} activeFeatureId={null} onSelectFeature={vi.fn()} />,
    );
    const badges = (): string[] => visibleShortcutBadgeTexts(container);

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    expect(badges()).toEqual(["1", "2", "3"]);

    act(() => vi.runOnlyPendingTimers());

    expect(badges()).toEqual([]);
  });

  it("archives all project sessions after confirmation", async () => {
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);

    await user.click(screen.getAllByLabelText("Project actions")[0]);
    await user.click(await screen.findByText("Archive all sessions"));

    expect(await screen.findByText('Archive all sessions in "Alpha Project"?')).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Archive" }));
    await vi.waitFor(() => expect(mockArchiveProjectSessions).toHaveBeenCalledWith({ id: 1 }));
  });

  it("does not archive sessions when the confirmation is cancelled", async () => {
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);

    await user.click(screen.getAllByLabelText("Project actions")[0]);
    await user.click(await screen.findByText("Archive all sessions"));
    await screen.findByText('Archive all sessions in "Alpha Project"?');

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockArchiveProjectSessions).not.toHaveBeenCalled();
  });

  it("does not archive sessions when Enter is pressed while Cancel is focused", async () => {
    const user = userEvent.setup();
    render(<ProjectTree activeProjectId={null} activeFeatureId={null} onSelectFeature={vi.fn()} />);

    await user.click(screen.getAllByLabelText("Project actions")[0]);
    await user.click(await screen.findByText("Archive all sessions"));
    await screen.findByText('Archive all sessions in "Alpha Project"?');

    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    cancelButton.focus();
    await user.keyboard("{Enter}");
    expect(mockArchiveProjectSessions).not.toHaveBeenCalled();
  });
});
