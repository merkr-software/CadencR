import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import type { GitSuccessResponse } from "@/api/generated";
import { act, render, screen, waitFor, within } from "@/test-utils";
import { WorktreeList } from "./WorktreeList";

const worktreeData = [
  {
    path: "/wt/feature-a",
    branch: "feature/a",
    head: "abc123",
    feature_id: 1,
    feature_title: "Feature A",
    feature_status: "active",
  },
  {
    path: "/wt/feature-b",
    branch: "feature/b",
    head: "def456",
    feature_id: 2,
    feature_title: "Feature B",
    feature_status: "archived",
  },
  {
    path: "/wt/orphan",
    branch: "orphan-branch",
    head: "ghi789",
    feature_id: null,
    feature_title: null,
    feature_status: null,
  },
];

type Reply = Partial<GitSuccessResponse>;
type Removal = (variables: unknown) => Promise<Reply>;

const api = vi.hoisted(() => ({
  listWorktrees: vi.fn(),
  deleteWorktree: vi.fn<Removal>(),
  removeOrphan: vi.fn<Removal>(),
}));

// Real mutations over a fake network: what a second removal does to the first is theirs.
type Hook = { mutation: UseMutationOptions<Reply, unknown, unknown> };
vi.mock("@/api/generated", () => ({
  useListProjectWorktrees: api.listWorktrees,
  useDeleteWorktree: ({ mutation }: Hook) =>
    useMutation({ ...mutation, mutationFn: (variables) => api.deleteWorktree(variables) }),
  useRemoveOrphanWorktree: ({ mutation }: Hook) =>
    useMutation({ ...mutation, mutationFn: (variables) => api.removeOrphan(variables) }),
  getListProjectWorktreesQueryKey: vi.fn(() => ["git", "worktrees"]),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

const DIRTY: Reply = { success: false, error: "dirty", blocked_reason: "dirty_worktree" };

/** A removal the test answers itself. */
function pendingRemoval(): { reply: (reply: Reply) => Promise<void> } {
  let resolve: (reply: Reply) => void = () => undefined;
  api.deleteWorktree.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  return {
    reply: async (reply) => {
      await act(async () => resolve(reply));
    },
  };
}

type User = ReturnType<typeof render>["user"];
async function removeRow(user: User, title: string): Promise<void> {
  const row = within(screen.getByText(title).closest("li") as HTMLElement);
  await user.click(row.getByRole("button"));
  await user.click(row.getByRole("button"));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listWorktrees.mockReturnValue({ data: worktreeData, isLoading: false });
  api.deleteWorktree.mockResolvedValue({ success: true });
  api.removeOrphan.mockResolvedValue({ success: true });
});

describe("WorktreeList", () => {
  it("shows loading state", () => {
    api.listWorktrees.mockReturnValue({ data: undefined, isLoading: true });
    render(<WorktreeList projectId={1} />);
    expect(screen.getByText(/loading worktrees/i)).toBeInTheDocument();
  });

  it("shows empty state when no worktrees", () => {
    api.listWorktrees.mockReturnValue({ data: [], isLoading: false });
    render(<WorktreeList projectId={1} />);
    expect(screen.getByText(/no worktrees/i)).toBeInTheDocument();
  });

  it("renders all worktrees", () => {
    render(<WorktreeList projectId={1} />);
    expect(screen.getByText("feature/a")).toBeInTheDocument();
    expect(screen.getByText("feature/b")).toBeInTheDocument();
    expect(screen.getByText("orphan-branch")).toBeInTheDocument();
  });

  it("groups worktrees by what became of their conversation", () => {
    render(<WorktreeList projectId={1} />);
    const group = (name: RegExp) => within(screen.getByRole("region", { name }));
    expect(group(/Active conversations/).getByText("Feature A")).toBeInTheDocument();
    expect(group(/Archived conversations/).getByText("Feature B")).toBeInTheDocument();
    // Without a conversation, a worktree goes by its folder.
    expect(group(/No linked conversation/).getByText("orphan")).toBeInTheDocument();
  });

  it("says why the list could not load instead of claiming it is empty", () => {
    api.listWorktrees.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    render(<WorktreeList projectId={1} />);
    expect(screen.getByText("Could not load worktrees: boom")).toBeInTheDocument();
    expect(screen.queryByText("No worktrees")).not.toBeInTheDocument();
  });

  it("keeps the list when a later refresh fails", () => {
    api.listWorktrees.mockReturnValue({
      data: worktreeData,
      isLoading: false,
      error: new Error("boom"),
    });
    render(<WorktreeList projectId={1} />);
    expect(screen.getByText("Could not load worktrees: boom")).toBeInTheDocument();
    expect(screen.getByText("Feature A")).toBeInTheDocument();
  });

  it("asks before removing, aloud too, and takes it back when the button loses focus", async () => {
    const { user } = render(<WorktreeList projectId={1} />);
    await user.click(screen.getAllByRole("button")[0]);
    expect(screen.getByText("Remove worktree")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove worktree. Click again to confirm" }),
    ).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByText("Remove worktree")).not.toBeInTheDocument();
    expect(api.deleteWorktree).not.toHaveBeenCalled();
  });

  it("removes on the second click, a spinner in place of the button meanwhile", async () => {
    const removal = pendingRemoval();
    const { user } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    expect(api.deleteWorktree).toHaveBeenCalledExactlyOnceWith({
      params: { project_id: 1, feature_id: 1, force: false, skip_destroy_commands: false },
    });
    expect(screen.getByLabelText("Removing worktree…")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    await removal.reply({ success: true });
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });

  it("removes a worktree without a conversation by its path", async () => {
    const { user } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "orphan");
    expect(api.removeOrphan).toHaveBeenCalledExactlyOnceWith({
      data: {
        project_id: 1,
        worktree_path: "/wt/orphan",
        force: false,
        skip_destroy_commands: false,
      },
    });
    expect(api.deleteWorktree).not.toHaveBeenCalled();
  });

  it("still reports a removal after another one started", async () => {
    const first = pendingRemoval();
    const second = pendingRemoval();
    const { user } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    await removeRow(user, "Feature B");
    await second.reply({ success: true });
    await first.reply(DIRTY);
    expect(screen.getByText("Worktree has local changes")).toBeInTheDocument();
    expect(screen.queryByLabelText("Removing worktree…")).not.toBeInTheDocument();
  });

  it("keeps every refusal: one opens, the others wait behind their warning", async () => {
    const first = pendingRemoval();
    const second = pendingRemoval();
    const { user, rerender } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    await removeRow(user, "Feature B");
    rerender(<WorktreeList projectId={1} visible={false} />);
    await first.reply(DIRTY);
    await second.reply({ ...DIRTY, blocked_reason: "destroy_script_failed" });
    rerender(<WorktreeList projectId={1} visible />);
    expect(screen.getByText("Worktree has local changes")).toBeInTheDocument();
    expect(screen.queryByText("Destroy commands failed")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Worktree has local changes")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Destroy commands failed" }));
    expect(screen.getByText("Destroy commands failed")).toBeInTheDocument();
    expect(api.deleteWorktree).toHaveBeenCalledTimes(2);
  });

  it("says a failed request once and gives the button back", async () => {
    api.deleteWorktree.mockRejectedValue(new Error("offline"));
    const { user } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    await waitFor(() => expect(screen.getAllByRole("button")).toHaveLength(3));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("offline", { scope: { projectId: 1 } });
  });

  it("holds a refusal back until its row is on screen", async () => {
    const removal = pendingRemoval();
    const { user, rerender } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    rerender(<WorktreeList projectId={1} visible={false} />);
    await removal.reply(DIRTY);
    expect(screen.queryByText("Worktree has local changes")).not.toBeInTheDocument();
    rerender(<WorktreeList projectId={1} visible />);
    expect(screen.getByText("Worktree has local changes")).toBeInTheDocument();
  });

  it("says a refusal in a toast once the list is closed", async () => {
    const removal = pendingRemoval();
    const { user, unmount } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    unmount();
    await removal.reply(DIRTY);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("dirty", { scope: { projectId: 1 } });
  });

  it("explains a failed destroy script and removes the worktree past it only on request", async () => {
    api.deleteWorktree.mockResolvedValueOnce({
      success: false,
      error: "Destroy script exited with status 1\ndocker: not found",
      blocked_reason: "destroy_script_failed",
    });
    const { user } = render(<WorktreeList projectId={1} />);
    await removeRow(user, "Feature A");
    expect(await screen.findByText("Destroy commands failed")).toBeInTheDocument();
    expect(screen.getByText(/docker: not found/)).toBeInTheDocument();
    expect(screen.queryByText("Worktree has local changes")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Force remove worktree" }));
    expect(api.deleteWorktree).toHaveBeenLastCalledWith({
      params: { project_id: 1, feature_id: 1, force: false, skip_destroy_commands: true },
    });
  });
});
