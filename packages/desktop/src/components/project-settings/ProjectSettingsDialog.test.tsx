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
  getSettingsFile: vi.fn(),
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

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useScanProjectIcons: () => ({ data: [], isFetching: false }),
  useGetProjectSettingsFile: generatedMocks.getSettingsFile,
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
vi.mock("@/components/custom-actions/CustomActionsManager", () => ({
  CustomActionsManager: () => null,
}));
// The import page is covered by its own tests.
vi.mock("@/components/import/ProjectImportPage", () => ({
  ProjectImportPage: () => <input type="search" aria-label="Search conversations" />,
}));
const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));
vi.mock("@/components/ModelSelector", () => ({
  ModelSelector: () => <div data-testid="model-selector" />,
}));

type User = ReturnType<typeof render>["user"];
const openPage = (user: User, name: RegExp): Promise<void> =>
  user.click(screen.getByRole("button", { name }));

describe("ProjectSettingsDialog", () => {
  beforeEach(() => {
    layout.phone = false;
    generatedMocks.getBranch.mockReturnValue({ data: { has_git: true, branch: "main" } });
    generatedMocks.getPublicationReadiness.mockClear();
    generatedMocks.getProjectSettings.mockReturnValue({ data: [] });
    generatedMocks.getSettingsFile.mockReturnValue({
      data: { path: "settings.json", content: "{}", warnings: [] },
      isLoading: false,
    });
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

  it("names the project and opens on its general page", async () => {
    const { user } = render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="My Project"
        open={true}
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByText("My Project")).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: /My Project.*Project settings/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "General" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
    await openPage(user, /Editor Tooling/);
    expect(screen.getByRole("link", { name: "Browse language servers" })).toHaveAttribute(
      "href",
      "/marketplace?kind=lsp",
    );
  });

  it("has a page to import conversations, whose search takes the first Escape", async () => {
    const onOpenChange = vi.fn();
    const { user } = render(
      <ProjectSettingsDialog
        projectId={1}
        projectName="My Project"
        open
        onOpenChange={onOpenChange}
      />,
    );
    await openPage(user, /^Conversations$/);
    expect(screen.getByRole("heading", { name: "Conversations" })).toBeInTheDocument();
    const search = screen.getByRole("searchbox");
    await user.type(search, "cart{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.clear(search);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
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

  it("opens on the list of pages on a phone, and comes back to it", async () => {
    layout.phone = true;
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="My Project" open onOpenChange={vi.fn()} />,
    );
    expect(screen.queryByRole("heading", { name: "General" })).not.toBeInTheDocument();
    await openPage(user, /Git & Automation/);
    expect(screen.getByRole("heading", { name: "Git & Automation" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "General" })).not.toBeInTheDocument();
    await openPage(user, /All settings/);
    expect(screen.getByRole("button", { name: "General" })).toBeInTheDocument();
  });

  it("says a broken settings file once, on the phone's list of pages too", async () => {
    layout.phone = true;
    generatedMocks.getSettingsFile.mockReturnValue({
      data: undefined,
      error: new Error("permission denied"),
      isLoading: false,
    });
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="My Project" open onOpenChange={vi.fn()} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("permission denied");
    await openPage(user, /General/);
    await openPage(user, /All settings/);
    await openPage(user, /Git & Automation/);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("keeps an edit when another page is opened before the pause", async () => {
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open onOpenChange={vi.fn()} />,
    );
    await openPage(user, /Git & Automation/);
    await user.type(screen.getByPlaceholderText(/pnpm install/i), "make");
    await openPage(user, /General/);
    await waitFor(() =>
      expect(generatedMocks.setProjectSetting).toHaveBeenCalledExactlyOnceWith({
        id: 1,
        data: { key: "setup_worktree", value: "make" },
      }),
    );
    await openPage(user, /Git & Automation/);
    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveValue("make");
  });

  it("renders branch prefix input", async () => {
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    await openPage(user, /Git & Automation/);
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

  it("renders setup worktree label", async () => {
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    await openPage(user, /Git & Automation/);
    expect(screen.getByText("Worktree setup commands")).toBeInTheDocument();
  });

  it("renders setup worktree commands as a shell editor", async () => {
    const { user } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open={true} onOpenChange={vi.fn()} />,
    );
    await openPage(user, /Git & Automation/);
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
    await openPage(user, /Git & Automation/);
    const destroyInput = screen.getByRole("textbox", { name: "Worktree destroy commands" });
    expect(destroyInput).toHaveValue("docker compose down");
    expect(screen.getByText("before")).toBeInTheDocument();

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

  it("shows publication preparation only for an explicit provider authoring project", async () => {
    const props = {
      projectId: 1,
      projectName: "Provider",
      authoringTarget: "provider" as const,
      open: true,
      onOpenChange: vi.fn(),
    };
    const { user, rerender } = render(<ProjectSettingsDialog {...props} />);
    await openPage(user, /Publication/);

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
    await openPage(user, /Git & Automation/);
    const setupInput = screen.getByPlaceholderText(/pnpm install/i);

    await user.type(setupInput, "pnpm install");
    expect(setupInput).toHaveValue("pnpm install");

    generatedMocks.getProjectSettings.mockReturnValue({
      data: [{ key: "setup_worktree", value: "echo stale" }],
    });
    rerender(<ProjectSettingsDialog {...props} />);

    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveValue("pnpm install");
  });

  it("saves the last edit when the dialog goes before the pause", async () => {
    generatedMocks.getProjectSettings.mockReturnValue({ data: [] });
    const { user, unmount } = render(
      <ProjectSettingsDialog projectId={1} projectName="Test" open onOpenChange={vi.fn()} />,
    );
    await openPage(user, /Git & Automation/);
    await user.type(screen.getByPlaceholderText(/pnpm install/i), "make");
    expect(generatedMocks.setProjectSetting).not.toHaveBeenCalled();
    unmount();
    expect(generatedMocks.setProjectSetting).toHaveBeenCalledExactlyOnceWith({
      id: 1,
      data: { key: "setup_worktree", value: "make" },
    });
  });

  it("starts another project from its own values, the last edit saved to the first", async () => {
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
    await openPage(user, /Git & Automation/);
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

    expect(generatedMocks.setProjectSetting).toHaveBeenCalledExactlyOnceWith({
      id: 1,
      data: { key: "setup_worktree", value: "local unsaved edit" },
    });
    await openPage(user, /Git & Automation/);
    expect(screen.getByPlaceholderText(/pnpm install/i)).toHaveValue(
      "pnpm install --frozen-lockfile",
    );
  });
});
