import { beforeEach, describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { screen, waitFor } from "@/test-utils";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { renderWithQueries, emptyWorkspaceSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { emptyLspCatalog } from "@/test-fixtures/lsp-queries";

const render = renderWithQueries(emptyWorkspaceSettings, emptyLspCatalog);
beforeEach(rejectApiRequests);

const generatedMocks = vi.hoisted(() => ({
  getProjectSettings: vi.fn(),
  getBranch: vi.fn(),
  getPublicationReadiness: vi.fn(),
  preparePublicationPackage: vi.fn(),
  setProjectSetting: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    to,
    search,
  }: {
    children: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={search ? `${to}?${new URLSearchParams(search)}` : to}>{children}</a>,
}));

vi.mock("../api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/generated")>()),
  useScanProjectIcons: () => ({ data: [], isFetching: false }),
  useGetProjectSettingsFile: () => ({
    data: { path: "settings.json", content: "{}", warnings: [] },
    isLoading: false,
  }),
  useGetBranch: generatedMocks.getBranch,
  useGetProjectSettings: generatedMocks.getProjectSettings,
  listPublicationOperations: async () => ({ operations: [] }),
  useGetProjectPublicationReadiness: generatedMocks.getPublicationReadiness,
  usePreparePublicationPackage: vi.fn(() => ({
    error: null,
    isError: false,
    isPending: false,
    mutate: generatedMocks.preparePublicationPackage,
    reset: vi.fn(),
  })),
  useSetProjectSetting: vi.fn(() => ({ mutate: generatedMocks.setProjectSetting })),
  useListProjectWorktrees: vi.fn(() => ({ data: [] })),
}));

// The custom actions list is covered by its own tests.
vi.mock("./custom-actions/CustomActionsManager", () => ({
  CustomActionsManager: () => null,
}));
const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));
vi.mock("./ModelSelector", () => ({
  ModelSelector: () => <div data-testid="model-selector" />,
}));

describe("ProjectSettingsDialog", () => {
  beforeEach(() => {
    layout.phone = false;
    generatedMocks.getBranch.mockReturnValue({ data: { has_git: true, branch: "main" } });
    generatedMocks.getPublicationReadiness.mockClear();
    generatedMocks.getProjectSettings.mockReturnValue({ data: [] });
    generatedMocks.getPublicationReadiness.mockReturnValue({
      data: undefined,
      isLoading: true,
      isRefetching: false,
      isError: false,
      refetch: vi.fn(),
    });
    generatedMocks.setProjectSetting.mockClear();
  });

  it("renders nothing when closed", () => {
    const { container } = render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="My Project"
        open={false}
        onOpenChange={vi.fn()}
      />,
    );
    expect(container.querySelector("[role='dialog']")).not.toBeInTheDocument();
  });

  it("renders dialog title with project name when open", () => {
    render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="My Project"
        open={true}
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByText("My Project")).toBeInTheDocument();
    expect(screen.getByText(/Project settings/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse language servers" })).toHaveAttribute(
      "href",
      "/marketplace?kind=lsp",
    );
  });

  it("opens as a full page on a phone, a centered box elsewhere", () => {
    const dialog = (): HTMLElement => screen.getByRole("dialog");
    const view = render(
      <ProjectSettingsDialog projectId={1} projectName="My Project" open onOpenChange={vi.fn()} />,
    );
    expect(dialog()).not.toHaveClass("phone-page-dialog");
    view.unmount();
    layout.phone = true;
    render(
      <ProjectSettingsDialog projectId={1} projectName="My Project" open onOpenChange={vi.fn()} />,
    );
    expect(dialog()).toHaveClass("phone-page-dialog");
  });

  it("renders branch prefix input", () => {
    render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    expect(screen.getByPlaceholderText(/e.g. feature\//i)).toBeInTheDocument();
  });

  it("replaces Git automation and worktrees with a neutral notice for a plain folder", () => {
    generatedMocks.getBranch.mockReturnValue({ data: { has_git: false, branch: null } });
    render(<ProjectSettingsDialog projectId={1} projectName="Notes" open onOpenChange={vi.fn()} />);
    expect(screen.getByText("This folder doesn’t use Git.")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Git & Automation")).not.toBeInTheDocument();
    expect(screen.queryByText("Worktrees")).not.toBeInTheDocument();
    expect(screen.queryByText(/Rescan|Scan for logos/)).not.toBeInTheDocument();
  });

  it("renders setup worktree label", () => {
    render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    expect(screen.getByText("Worktree setup commands")).toBeInTheDocument();
  });

  it("renders setup worktree commands as a shell editor", () => {
    render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    expect(screen.getAllByText("Shell")).toHaveLength(2);
    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveClass("font-mono");
  });

  it("saves destroy commands, presented as running before the worktree is removed", async () => {
    generatedMocks.getProjectSettings.mockReturnValue({
      data: [{ key: "destroy_worktree", value: "docker compose down" }],
    });
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    const destroyInput = screen.getByRole("textbox", { name: "Worktree destroy commands" });
    expect(destroyInput).toHaveValue("docker compose down");
    expect(screen.getByText("before")).toBeInTheDocument();
    expect(
      screen.getByText("runs before the worktree is removed · one command per line"),
    ).toBeInTheDocument();

    await user.type(destroyInput, " -v");

    await waitFor(() =>
      expect(generatedMocks.setProjectSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { key: "destroy_worktree", value: "docker compose down -v" },
        }),
      ),
    );
  });

  it("does not render removed autonomy, parallel, or QA settings", () => {
    render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    expect(screen.queryByRole("radiogroup", { name: /agent autonomy/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Parallel agent execution/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/QA testing procedure/i)).not.toBeInTheDocument();
  });

  it("shows publication preparation only for an explicit provider authoring project", () => {
    const props = {
      projectId: 1,
      projectName: "Provider",
      authoringTarget: "provider" as const,
      open: true,
      onOpenChange: vi.fn(),
    };
    const { rerender } = render(<ProjectSettingsDialog {...props} />);

    expect(screen.getByText("Provider publication preparation")).toBeInTheDocument();
    expect(screen.getByText("Prepare a local provider bundle")).toBeInTheDocument();

    rerender(<ProjectSettingsDialog {...props} authoringTarget={undefined} />);

    expect(screen.queryByText("Provider publication preparation")).not.toBeInTheDocument();
    expect(screen.queryByText("Prepare a local provider bundle")).not.toBeInTheDocument();

    rerender(<ProjectSettingsDialog {...props} authoringTarget="theme" />);

    expect(screen.queryByText("Provider publication preparation")).not.toBeInTheDocument();
    expect(screen.queryByText("Prepare a local provider bundle")).not.toBeInTheDocument();

    // A plugin of several parts is checked here and packed with the command line.
    rerender(<ProjectSettingsDialog {...props} authoringTarget="plugin" />);

    expect(screen.getByText("Plugin publication preparation")).toBeInTheDocument();
    expect(screen.queryByText(/^Prepare a local/)).not.toBeInTheDocument();
  });

  it("closes dialog when escape is pressed", async () => {
    const onOpenChange = vi.fn();
    const { user } = render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="Test"
        open={true}
        onOpenChange={onOpenChange}
      />,
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not replace in-progress setup command edits when settings load late", async () => {
    generatedMocks.getProjectSettings.mockReturnValue({ data: undefined });
    const props = {
      projectId: 1,
      projectName: "Test",
      open: true,
      onOpenChange: vi.fn(),
    };
    const { user, rerender } = render(<ProjectSettingsDialog {...props} />);
    const setupInput = screen.getByPlaceholderText(/pnpm install/i);

    await user.type(setupInput, "pnpm install");
    expect(setupInput).toHaveValue("pnpm install");

    generatedMocks.getProjectSettings.mockReturnValue({
      data: [{ key: "setup_worktree", value: "echo stale" }],
    });
    rerender(<ProjectSettingsDialog {...props} />);

    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveValue("pnpm install");
  });

  it("resets dirty setup command edits when switching projects", async () => {
    generatedMocks.getProjectSettings.mockImplementation((projectId: number) => ({
      data:
        projectId === 2
          ? [{ key: "setup_worktree", value: "pnpm install --frozen-lockfile" }]
          : [{ key: "setup_worktree", value: "pnpm install" }],
    }));
    const onOpenChange = vi.fn();
    const { user, rerender } = render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="First"
        open={true}
        onOpenChange={onOpenChange}
      />,
    );
    const setupInput = screen.getByPlaceholderText(/pnpm install/i);

    await user.clear(setupInput);
    await user.type(setupInput, "local unsaved edit");
    expect(setupInput).toHaveValue("local unsaved edit");

    rerender(
      <ProjectSettingsDialog
        projectId={2}
        projectName="Second"
        open={true}
        onOpenChange={onOpenChange}
      />,
    );

    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveValue(
      "pnpm install --frozen-lockfile",
    );
  });
});
