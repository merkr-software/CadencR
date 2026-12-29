import { describe, it, expect, beforeEach, vi } from "vitest";
import { useState, type ReactElement } from "react";
import userEvent from "@testing-library/user-event";
import { fireEvent, screen, waitFor } from "@/test-utils";
import { renderWithQueries, seedQuery } from "@/test-fixtures/render-with-queries";
import { ArchiveFeatureDialog } from "./ArchiveFeatureDialog";
import {
  getGetProjectSettingsQueryKey,
  type Feature,
  type GitStatusSnapshot,
} from "@/api/generated";
import { useBrowserStore } from "@/stores/browser-store";

const { mockBranchCheck, mockGitStatus, mockListFeatureActivity, mockArchivePreview } = vi.hoisted(
  () => ({
    mockBranchCheck: vi.fn(),
    mockGitStatus: vi.fn(),
    mockListFeatureActivity: vi.fn(),
    mockArchivePreview: vi.fn(),
  }),
);

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useCheckBranchDelete: mockBranchCheck,
  useGetGitStatus: mockGitStatus,
  useListFeatureActivity: mockListFeatureActivity,
  useGetFeatureArchivePreview: mockArchivePreview,
}));

/** The single archive request, with everything the dialog left unchecked. */
function request(overrides: Record<string, boolean> = {}): Record<string, boolean> {
  return {
    include_parent: false,
    include_descendants: false,
    kill_terminals: false,
    close_browser_tabs: false,
    remove_worktree: false,
    remove_branch: false,
    force_remove_worktree: false,
    force_remove_branch: false,
    ...overrides,
  };
}

const feature: Feature = {
  id: 1,
  uuid: "feature-uuid-1",
  title: "Feature One",
  status: "active",
  type: "ws-session",
  project_id: 1,
  is_pinned: false,
  created_at: "2026-01-01T00:00:00Z",
};

const render = renderWithQueries((client) => {
  seedQuery(client, getGetProjectSettingsQueryKey(feature.project_id), []);
});

const nextFeature: Feature = {
  ...feature,
  id: 2,
  title: "Feature Two",
  created_at: "2026-01-02T00:00:00Z",
};

function dirtyStatus(overrides: Partial<GitStatusSnapshot> = {}): GitStatusSnapshot {
  return {
    feature_id: 1,
    current_branch: "feature/one",
    target_branch: "main",
    uncommitted_count: 2,
    staged_count: 0,
    unstaged_count: 1,
    untracked_count: 1,
    ahead_of_remote: 0,
    behind_remote: 0,
    ahead_of_target: 0,
    has_remote: true,
    shared_with: [],
    computed_at: 1,
    ...overrides,
  };
}

function renderDialog(
  overrides: {
    hasLiveWorktree?: boolean;
    hasResidualWorktreeDirectory?: boolean;
    showWorktreeRemoval?: boolean;
    showBranchRemoval?: boolean;
    externalWorktree?: boolean;
    worktreeSharedWith?: readonly number[];
  } = {},
) {
  const onArchive = vi.fn().mockResolvedValue({ archived_ids: [feature.id] });
  const onOpenChange = vi.fn();
  const view = render(
    <ArchiveFeatureDialog
      open
      feature={feature}
      projectId={1}
      hasLiveWorktree={overrides.hasLiveWorktree ?? false}
      hasResidualWorktreeDirectory={overrides.hasResidualWorktreeDirectory ?? false}
      showWorktreeRemoval={overrides.showWorktreeRemoval ?? true}
      showBranchRemoval={overrides.showBranchRemoval ?? true}
      externalWorktree={overrides.externalWorktree}
      worktreeSharedWith={overrides.worktreeSharedWith}
      onOpenChange={onOpenChange}
      onArchive={onArchive}
    />,
  );
  return { onArchive, onOpenChange, ...view };
}

describe("ArchiveFeatureDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBrowserStore.setState({ countsByScope: {} });
    mockBranchCheck.mockReturnValue({
      data: {
        branch: "feature/one",
        current_branch: "feature/one",
        target_branch: "main",
        merged: true,
      },
      isLoading: false,
    });
    mockGitStatus.mockReturnValue({ data: undefined, isLoading: false });
    mockListFeatureActivity.mockReturnValue({ data: [] });
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [], descendant_ids: [] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
  });

  function withRunningShells(count: number): void {
    mockListFeatureActivity.mockReturnValue({
      data: [{ feature_id: 1, shell_count: count }],
    });
  }

  it("uses Cmd+Enter, not plain Enter, to confirm archiving", async () => {
    const user = userEvent.setup();
    const { onArchive } = renderDialog();

    await user.keyboard("{Enter}");

    expect(onArchive).not.toHaveBeenCalled();

    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(onArchive).toHaveBeenCalledWith(1, request()));
  });

  it("ignores repeated confirm keys while the archive dialog is closing", async () => {
    const user = userEvent.setup();
    const onArchive = vi.fn().mockResolvedValue({ archived_ids: [1] });

    function DelayedCloseHarness(): ReactElement {
      const [dialogFeature, setDialogFeature] = useState(feature);
      return (
        <ArchiveFeatureDialog
          open
          feature={dialogFeature}
          projectId={1}
          hasLiveWorktree={false}
          hasResidualWorktreeDirectory={false}
          showWorktreeRemoval
          showBranchRemoval
          onOpenChange={vi.fn()}
          onArchive={(featureId, options) => {
            onArchive(featureId, options);
            setDialogFeature(nextFeature);
          }}
        />
      );
    }

    render(<DelayedCloseHarness />);

    screen.getByRole("button", { name: /archive/i }).focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await user.keyboard("{Enter}");

    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledWith(1, request());
  });

  it.each([
    { parent: false, descendants: false },
    { parent: true, descendants: false },
    { parent: false, descendants: true },
    { parent: true, descendants: true },
  ])("submits independent linked-session choices: $parent/$descendants", async (choice) => {
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [8], descendant_ids: [9, 10] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    const user = userEvent.setup();
    const { onArchive } = renderDialog();

    if (choice.parent) await user.click(screen.getByText("Archive parent"));
    if (choice.descendants) await user.click(screen.getByText("Archive 2 descendants"));
    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ include_parent: choice.parent, include_descendants: choice.descendants }),
    );
  });

  it("shows only eligible relative choices", () => {
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [], descendant_ids: [9] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    renderDialog();

    expect(screen.queryByText("Archive parent")).not.toBeInTheDocument();
    expect(screen.getByText("Archive 1 descendant")).toBeInTheDocument();
  });

  it("shows preview loading and an actionable error", async () => {
    const refetch = vi.fn();
    mockArchivePreview.mockReturnValueOnce({
      data: undefined,
      isFetching: true,
      error: null,
      refetch,
    });
    const { unmount } = renderDialog();
    expect(screen.getByText("Checking linked sessions…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /archive/i })).toBeDisabled();
    unmount();

    mockArchivePreview.mockReturnValue({
      data: undefined,
      isFetching: false,
      error: new Error("preview unavailable"),
      refetch,
    });
    const user = userEvent.setup();
    renderDialog();
    expect(screen.getByRole("alert")).toHaveTextContent("preview unavailable");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("uses layout-aware P and C mnemonics without modifiers", () => {
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [8], descendant_ids: [9] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    renderDialog();
    const dialog = screen.getByRole("dialog");

    fireEvent.keyDown(dialog, { key: "p", code: "KeyQ" });
    fireEvent.keyDown(dialog, { key: "c", code: "KeyC" });
    expect(screen.getByRole("checkbox", { name: /archive parent/i })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /archive 1 descendant/i })).toBeChecked();

    fireEvent.keyDown(dialog, { key: "p", code: "KeyP", metaKey: true });
    expect(screen.getByRole("checkbox", { name: /archive parent/i })).toBeChecked();
  });

  it("resets relative selections for a different feature", async () => {
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [8], descendant_ids: [] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    const user = userEvent.setup();
    const { rerender } = render(
      <ArchiveFeatureDialog
        open
        feature={feature}
        projectId={1}
        hasLiveWorktree={false}
        hasResidualWorktreeDirectory={false}
        showWorktreeRemoval={false}
        showBranchRemoval={false}
        onOpenChange={vi.fn()}
        onArchive={vi.fn().mockResolvedValue({ archived_ids: [] })}
      />,
    );
    await user.click(screen.getByText("Archive parent"));
    expect(screen.getByRole("checkbox", { name: /archive parent/i })).toBeChecked();
    rerender(
      <ArchiveFeatureDialog
        open
        feature={nextFeature}
        projectId={1}
        hasLiveWorktree={false}
        hasResidualWorktreeDirectory={false}
        showWorktreeRemoval={false}
        showBranchRemoval={false}
        onOpenChange={vi.fn()}
        onArchive={vi.fn().mockResolvedValue({ archived_ids: [] })}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /archive parent/i })).not.toBeChecked(),
    );
  });

  it("sends the cleanup with the archive and closes without waiting for the service", async () => {
    const onArchive = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ArchiveFeatureDialog
        open
        feature={feature}
        projectId={1}
        hasLiveWorktree={false}
        hasResidualWorktreeDirectory={false}
        showWorktreeRemoval
        showBranchRemoval={false}
        onOpenChange={onOpenChange}
        onArchive={onArchive}
      />,
    );
    expect(
      screen.getByText("Delete the related worktree folder without deleting the branch."),
    ).toBeInTheDocument();
    await user.click(screen.getByText("Remove worktree"));
    await user.click(screen.getByRole("button", { name: /archive/i }));
    expect(onArchive).toHaveBeenCalledExactlyOnceWith(1, request({ remove_worktree: true }));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("hides the kill-terminals option when the feature has no live shells", () => {
    renderDialog();
    expect(screen.queryByText("Kill terminals")).not.toBeInTheDocument();
  });

  it("kills running terminals via the T shortcut when archiving", async () => {
    withRunningShells(2);
    const user = userEvent.setup();
    const { onArchive } = renderDialog();

    expect(screen.getByText(/Stop the 2 running shells/i)).toBeInTheDocument();

    await user.keyboard("t");
    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(1, request({ kill_terminals: true }));
  });

  it("closes the session's browser tabs with its shells through the same option", async () => {
    withRunningShells(1);
    useBrowserStore.setState({ countsByScope: { 1: 2 } });
    const user = userEvent.setup();
    const { onArchive } = renderDialog();

    expect(screen.getByText("Close terminals & browsers")).toBeInTheDocument();
    expect(
      screen.getByText(/Stop the 1 running shell and close the 2 browser tabs/i),
    ).toBeInTheDocument();
    await user.keyboard("t");
    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ kill_terminals: true, close_browser_tabs: true }),
    );
  });

  it("does not kill terminals when the option is left unchecked", async () => {
    withRunningShells(1);
    const user = userEvent.setup();
    const { onArchive } = renderDialog();

    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(1, request());
  });

  it("does not eagerly fetch git status on modal open until Remove worktree is checked", async () => {
    mockGitStatus.mockReturnValue({ data: dirtyStatus(), isLoading: false });
    const user = userEvent.setup();
    renderDialog({ hasLiveWorktree: true });

    expect(mockGitStatus).toHaveBeenLastCalledWith(
      { feature_id: 1 },
      { query: { enabled: false, retry: false } },
    );
    expect(screen.queryByText(/permanently lose local changes/i)).not.toBeInTheDocument();

    await user.click(screen.getByText("Remove worktree"));

    expect(mockGitStatus).toHaveBeenLastCalledWith(
      { feature_id: 1 },
      { query: { enabled: true, retry: false } },
    );
    expect(screen.getByText(/permanently lose local changes/i)).toBeInTheDocument();
  });

  it("warns and force-removes dirty worktrees", async () => {
    mockGitStatus.mockReturnValue({ data: dirtyStatus(), isLoading: false });
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: true });

    await user.click(screen.getByText("Remove worktree"));

    expect(screen.getByText(/permanently lose local changes/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ remove_worktree: true, force_remove_worktree: true }),
    );
  });

  it("removes a worktree the user made only after telling them", async () => {
    mockGitStatus.mockReturnValue({
      data: dirtyStatus({ uncommitted_count: 0, unstaged_count: 0, untracked_count: 0 }),
      isLoading: false,
    });
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: true, externalWorktree: true });
    expect(screen.queryByText(/created outside Cadencr/i)).not.toBeInTheDocument();

    await user.click(screen.getByText("Remove worktree"));
    expect(screen.getByText(/created outside Cadencr/i)).toBeInTheDocument();
    expect(screen.queryByText(/permanently lose local changes/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /archive & force delete/i }));

    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ remove_worktree: true, force_remove_worktree: true }),
    );
  });

  it("does not force the removal of the user's worktree while its state is unknown", async () => {
    mockGitStatus.mockReturnValue({ isLoading: false, isError: true, error: new Error("no git") });
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: true, externalWorktree: true });

    await user.click(screen.getByText("Remove worktree"));
    await user.click(screen.getByRole("button", { name: /archive/i }));

    expect(onArchive).toHaveBeenCalledWith(1, request({ remove_worktree: true }));
  });

  it("keeps a worktree another conversation uses, unless it is archived along", async () => {
    mockGitStatus.mockReturnValue({ data: undefined, isLoading: false });
    mockArchivePreview.mockReturnValue({
      data: { parent_ids: [], descendant_ids: [9] },
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: true, worktreeSharedWith: [9] });
    const removeWorktree = screen.getByRole("checkbox", { name: /remove worktree/i });

    expect(removeWorktree).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /remove branch/i })).toBeDisabled();
    expect(screen.getByText(/another conversation still uses this worktree/i)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "w" });
    expect(removeWorktree).not.toBeChecked();

    await user.click(screen.getByText("Archive 1 descendant"));
    await user.click(screen.getByText("Remove worktree"));
    expect(removeWorktree).toBeChecked();

    // Kept after all: the worktree is in use again.
    await user.click(screen.getByText("Archive 1 descendant"));
    expect(removeWorktree).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: /archive/i }));
    expect(onArchive).toHaveBeenCalledWith(1, request());
  });

  it("force-removes residual files from an invalid worktree folder", async () => {
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasResidualWorktreeDirectory: true });

    await user.click(screen.getByText("Remove worktree"));

    expect(screen.getByText(/Git no longer recognizes this worktree/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /archive/i }));
    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ remove_worktree: true, force_remove_worktree: true }),
    );
  });

  it("asks for the worktree removal along with the branch", async () => {
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: false });

    await user.click(screen.getByText("Remove branch"));

    expect(screen.getByRole("checkbox", { name: /remove worktree/i })).toBeChecked();
    await user.click(screen.getByRole("button", { name: /archive/i }));
    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ remove_worktree: true, remove_branch: true }),
    );
  });

  it("forces an unmerged branch only after its warning was shown", async () => {
    mockBranchCheck.mockReturnValue({
      data: {
        branch: "feature/one",
        current_branch: "feature/one",
        target_branch: "main",
        merged: false,
      },
      isLoading: false,
    });
    const user = userEvent.setup();
    const { onArchive } = renderDialog({ hasLiveWorktree: false });

    await user.click(screen.getByText("Remove branch"));
    await user.click(screen.getByRole("button", { name: /archive & force delete/i }));
    expect(onArchive).toHaveBeenCalledWith(
      1,
      request({ remove_worktree: true, remove_branch: true, force_remove_branch: true }),
    );
  });

  it("does not allow branch removal when a no-worktree session is on the target branch", async () => {
    mockBranchCheck.mockReturnValue({
      data: { branch: "main", current_branch: "main", target_branch: "main", merged: true },
      isLoading: false,
    });
    const user = userEvent.setup();
    renderDialog({ showWorktreeRemoval: false });

    await user.click(screen.getByText("Remove branch"));

    expect(screen.getByRole("checkbox", { name: /remove branch/i })).not.toBeChecked();
    expect(screen.getByText(/cannot remove the target branch/i)).toBeInTheDocument();
  });

  it("explains no-worktree branch removal checks out the target before deleting", async () => {
    const user = userEvent.setup();
    renderDialog({ showWorktreeRemoval: false });

    await user.click(screen.getByText("Remove branch"));

    expect(screen.getByRole("checkbox", { name: /remove branch/i })).toBeChecked();
    expect(screen.getByText(/checkout main before deleting feature\/one/i)).toBeInTheDocument();
  });

  it("does not allow removing the default branch", async () => {
    mockBranchCheck.mockReturnValue({
      data: {
        branch: "main",
        current_branch: "feature/one",
        target_branch: "develop",
        default_branch: "main",
        is_default_branch: true,
        merged: true,
      },
      isLoading: false,
    });
    const user = userEvent.setup();
    renderDialog({ showWorktreeRemoval: false });

    await user.click(screen.getByText("Remove branch"));

    expect(screen.getByRole("checkbox", { name: /remove branch/i })).not.toBeChecked();
    expect(screen.getByText(/cannot remove the default branch/i)).toBeInTheDocument();
  });

  it("shows only archive confirmation when branch and worktree cleanup are unavailable", () => {
    renderDialog({ showWorktreeRemoval: false, showBranchRemoval: false });

    expect(screen.queryByText("Remove worktree")).not.toBeInTheDocument();
    expect(screen.queryByText("Remove branch")).not.toBeInTheDocument();
    expect(mockBranchCheck).toHaveBeenCalledWith(
      { project_id: 1, feature_id: 1 },
      { query: { enabled: false, retry: false } },
    );
  });
});
