import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GitStatusSnapshot, PrStatusSnapshot, PrSummary } from "@/api/generated";
import { act, fireEvent, render, screen, within } from "@/test-utils";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { usePrStatusStore } from "@/stores/usePrStatusStore";

const mocks = vi.hoisted(() => ({
  updateTarget: vi.fn(),
  linkBranch: vi.fn(),
  unlinkBranch: vi.fn(),
  phone: false,
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.phone }));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListBranches: () => ({
    data: [
      { name: "main", is_local: true },
      { name: "develop", is_local: true },
    ],
    isLoading: false,
    isError: false,
    error: null,
  }),
  useUpdateTargetBranch: () => ({ mutate: mocks.updateTarget, mutateAsync: mocks.updateTarget }),
  useLinkFeatureBranch: () => ({ mutate: mocks.linkBranch, mutateAsync: mocks.linkBranch }),
  useUnlinkFeatureBranch: () => ({ mutate: mocks.unlinkBranch }),
  useListOpenPrs: () => ({ data: [], isPending: false, isError: false }),
  useLinkPullRequest: () => ({ mutateAsync: vi.fn() }),
  useGetFeatureSettings: () => ({ data: [] }),
}));

import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { BranchBar } from "./BranchBar";

function status(overrides: Partial<GitStatusSnapshot> = {}): GitStatusSnapshot {
  return {
    feature_id: 7,
    current_branch: "fix/b",
    target_branch: "feature/a",
    uncommitted_count: 0,
    staged_count: 0,
    unstaged_count: 0,
    untracked_count: 0,
    ahead_of_remote: 0,
    behind_remote: 0,
    ahead_of_target: 2,
    behind_target: 1,
    target_resolved: true,
    has_remote: true,
    compare_url: null,
    action_label: null,
    computed_at: 1,
    thread_branches: [
      {
        name: "fix/b",
        origin: "agent",
        target_branch: "feature/a",
        is_current: true,
        last_seen_at: "2026-10-16T10:00:00.000Z",
      },
      { name: "feature/a", origin: "provisioned", target_branch: "main", is_current: false },
    ],
    ...overrides,
  };
}

function pr(number: number, branch: string, overrides: Partial<PrSummary> = {}): PrSummary {
  return {
    number,
    title: `PR ${number}`,
    body_markdown: "",
    state: "open",
    url: `https://forge.test/pr/${number}`,
    source_branch: branch,
    target_branch: "main",
    head_sha: "abc",
    review_state: "none",
    author: { username: "me" },
    updated_at: "2026-10-16T00:00:00Z",
    pr_label: "Pull request",
    ...overrides,
  };
}

function prStatus(overrides: Partial<PrStatusSnapshot> = {}): PrStatusSnapshot {
  return {
    feature_id: 7,
    fetched_at: 1,
    setup_required: false,
    error: null,
    pr: pr(12, "fix/b"),
    ci: { state: "passing", checks: [] },
    other_prs: [
      {
        branch: "feature/a",
        pr: pr(10, "feature/a"),
        ci: { state: "failing", checks: [] },
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.phone = false;
  mocks.updateTarget.mockReset().mockResolvedValue({ success: true });
  mocks.linkBranch.mockReset().mockResolvedValue({ success: true });
  mocks.unlinkBranch.mockReset().mockResolvedValue({ success: true });
  useGitStatusStore.setState(useGitStatusStore.getInitialState());
  usePrStatusStore.setState({ byFeature: {}, latestFetchedAtByFeature: {} });
});

/** A worktree on "fix/b", forked from "main". */
function worktree(overrides: Partial<WorktreeSetupState> = {}): WorktreeSetupState {
  return {
    branch: "fix/b",
    branchExists: true,
    status: "ready",
    place: {
      kind: "worktree",
      ready: true,
      error: null,
      base: "main",
      branch: "fix/b",
      reused: false,
      setup: null,
    },
    path: "/worktrees/shop/fix-b",
    healthError: null,
    isMissing: false,
    sessionId: undefined,
    onRetrySetup: undefined,
    ...overrides,
  };
}

function renderBar(setup: WorktreeSetupState | null = null) {
  return render(<BranchBar featureId={7} projectId={3} worktree={setup} />);
}

const trigger = (): HTMLElement =>
  screen.getByRole("button", { name: /^Branch, target and worktree/ });

describe("BranchBar", () => {
  it("names the live branch and its target once, with a count of the others", () => {
    useGitStatusStore.getState().setStatus(status());
    usePrStatusStore.getState().setStatus(prStatus());
    renderBar();

    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: fix/b → feature/a");
    expect(screen.getAllByText("fix/b")).toHaveLength(1);
    // The other branch's checks fail: the count says so before the menu opens.
    const others = trigger().querySelector("[data-other-branches]")!;
    expect(others).toHaveTextContent("+1");
    expect(others.className).toContain("--acc-red");
    expect(screen.getByRole("button", { name: /^Open Pull request #12/ })).toBeInTheDocument();
  });

  it("follows the checkout, whatever branch the worktree was made for", () => {
    useGitStatusStore.getState().setStatus(status());
    renderBar(worktree());
    expect(trigger()).toHaveTextContent("fix/b");

    act(() =>
      useGitStatusStore.getState().setStatus(
        status({
          current_branch: "fix/c",
          target_branch: "main",
          computed_at: 2,
          thread_branches: [
            { name: "fix/c", origin: "checked_out", target_branch: "main", is_current: true },
          ],
        }),
      ),
    );
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: fix/c → main");
  });

  it("names the branch announced for a worktree being made, not the project's", () => {
    useGitStatusStore.getState().setStatus(status({ current_branch: "main" }));
    renderBar(worktree({ status: "creating", branch: "feature/new" }));
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: feature/new");
    expect(screen.getByText("creating")).toBeInTheDocument();
  });

  it("names the project's branch again once making the worktree failed", () => {
    // Where the Git actions would run: hiding it is how a commit lands on the wrong branch.
    useGitStatusStore.getState().setStatus(
      status({
        current_branch: "main",
        thread_branches: [
          { name: "feature/new", origin: "provisioned", target_branch: "main", is_current: true },
        ],
      }),
    );
    renderBar(worktree({ status: "create-error", branch: "feature/new" }));
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: main");
    expect(screen.getByText("not created")).toBeInTheDocument();
  });

  it.each(["main", "origin/main"])("shows no target for the trunk, compared with %s", (target) => {
    useGitStatusStore.getState().setStatus(
      status({
        current_branch: "main",
        target_branch: target,
        thread_branches: [
          { name: "main", origin: "head", target_branch: target, is_current: true },
        ],
      }),
    );
    renderBar();
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: main");
    expect(document.querySelector("[data-branch-target]")).toBeNull();
  });

  it("stops waiting for a branch once the Git status failed", () => {
    renderBar();
    expect(trigger().querySelector(".animate-pulse")).not.toBeNull();
    act(() => useGitStatusStore.getState().hydrateStatus(7, "git is not installed"));
    expect(trigger().querySelector(".animate-pulse")).toBeNull();
    expect(trigger()).toHaveTextContent("—");
  });

  it("opens from the keyboard", () => {
    useGitStatusStore.getState().setStatus(status());
    renderBar();
    fireEvent.keyDown(window, { key: "√", code: "KeyV", metaKey: true, altKey: true });
    expect(document.querySelector("[data-branch-target-field]")).not.toBeNull();
  });
});

describe("branch menu", () => {
  it("shows the target, the pull request and the other branches", async () => {
    useGitStatusStore.getState().setStatus(status());
    usePrStatusStore.getState().setStatus(prStatus());
    const { user } = renderBar();
    await user.click(trigger());

    const target = screen.getByRole("button", { name: /^Target feature\/a/ });
    expect(target).toHaveFocus();
    expect(screen.getByTitle("Commits ahead: 2. Commits behind: 1.")).toHaveTextContent("↑2↓1");
    expect(screen.getByRole("button", { name: "Open #12 PR 12" })).toBeInTheDocument();
    expect(screen.getByText("None: works in the project folder")).toBeInTheDocument();

    const rows = document.querySelectorAll<HTMLElement>("[data-thread-branch]");
    expect([...rows].map((row) => row.dataset.threadBranch)).toEqual(["feature/a"]);
    const other = within(rows[0]);
    expect(other.getByRole("button", { name: "Change target of feature/a" })).toHaveTextContent(
      "main",
    );
    expect(other.getByRole("button", { name: /^Open Pull request #10/ })).toBeInTheDocument();
    // The branch the conversation was created on cannot be unlinked.
    expect(other.queryByRole("button", { name: "Unlink feature/a" })).toBeNull();
  });

  it("changes the target of the current branch, then comes back", async () => {
    useGitStatusStore.getState().setStatus(status());
    const { user } = renderBar();
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: /^Target feature\/a/ }));
    await user.click(screen.getByRole("button", { name: "Select local branch develop" }));

    expect(mocks.updateTarget).toHaveBeenCalledWith({
      id: 7,
      data: { target_branch: "develop", branch: "fix/b" },
    });
    expect(await screen.findByRole("button", { name: /^Target/ })).toBeInTheDocument();
  });

  it("changes the target of another branch", async () => {
    useGitStatusStore.getState().setStatus(status());
    const { user } = renderBar();
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "Change target of feature/a" }));
    await user.click(screen.getByRole("button", { name: "Select local branch develop" }));
    expect(mocks.updateTarget).toHaveBeenCalledWith({
      id: 7,
      data: { target_branch: "develop", branch: "feature/a" },
    });
  });

  it("offers the branch the worktree came from as target when it is another one", async () => {
    useGitStatusStore.getState().setStatus(status());
    const { user } = renderBar(worktree());
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "Use as target" }));
    expect(mocks.updateTarget).toHaveBeenCalledWith({
      id: 7,
      data: { target_branch: "main", branch: "fix/b" },
    });
  });

  it("takes a base and its remote copy for the same target", async () => {
    useGitStatusStore.getState().setStatus(
      status({
        target_branch: "origin/main",
        thread_branches: [
          { name: "fix/b", origin: "provisioned", target_branch: "origin/main", is_current: true },
        ],
      }),
    );
    const { user } = renderBar(worktree());
    await user.click(trigger());
    expect(screen.getByText("Created from")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use as target" })).toBeNull();
  });

  it("offers to attach a pull request only when there is a remote", async () => {
    useGitStatusStore.getState().setStatus(status({ has_remote: false }));
    const { user } = renderBar();
    await user.click(trigger());
    expect(screen.queryByRole("button", { name: "Attach a pull request…" })).toBeNull();

    act(() =>
      useGitStatusStore
        .getState()
        .setStatus(status({ computed_at: 2, action_label: "Open merge request" })),
    );
    await user.click(screen.getByRole("button", { name: "Attach a merge request…" }));
    expect(screen.getByPlaceholderText("Title, branch, number or link…")).toHaveFocus();
  });

  it("opens a bottom sheet on phone, its pickers inside", async () => {
    mocks.phone = true;
    useGitStatusStore.getState().setStatus(status());
    const { user } = renderBar();

    await user.click(trigger());
    const sheet = await screen.findByRole("dialog", { name: "Branch, target and worktree" });
    expect(sheet).toHaveAttribute("data-phone-sheet");
    await user.click(within(sheet).getByRole("button", { name: /^Target feature\/a/ }));
    expect(within(sheet).getByPlaceholderText("Search branches…")).not.toHaveFocus();
    await user.click(within(sheet).getByRole("button", { name: "Select local branch develop" }));
    expect(mocks.updateTarget).toHaveBeenCalledOnce();
  });

  it("counts nothing against a target that is no branch here", async () => {
    // The backend leaves the field out rather than sending false.
    useGitStatusStore
      .getState()
      .setStatus(status({ target_resolved: undefined, ahead_of_target: 0, behind_target: 0 }));
    const { user } = renderBar();
    await user.click(trigger());
    expect(screen.getByRole("button", { name: /^Target feature\/a/ })).toBeInTheDocument();
    expect(screen.queryByTitle(/^Commits ahead/)).toBeNull();
  });

  it("unlinks the current branch, unless the conversation was created on it", async () => {
    useGitStatusStore.getState().setStatus(status());
    const { user } = renderBar();
    await user.click(trigger());
    expect(screen.getByText("agent")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Unlink fix/b" }));
    expect(mocks.unlinkBranch).toHaveBeenCalledWith({ id: 7, data: { branch: "fix/b" } });

    act(() =>
      useGitStatusStore.getState().setStatus(
        status({
          computed_at: 2,
          thread_branches: [
            { name: "fix/b", origin: "provisioned", target_branch: "main", is_current: true },
          ],
        }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Unlink fix/b" })).toBeNull();
  });

  it("unlinks another branch", async () => {
    useGitStatusStore.getState().setStatus(
      status({
        thread_branches: [
          { name: "fix/b", origin: "provisioned", target_branch: "main", is_current: true },
          { name: "fix/old", origin: "agent", target_branch: "main", is_current: false },
        ],
      }),
    );
    const { user } = renderBar();
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "Unlink fix/old" }));
    expect(mocks.unlinkBranch).toHaveBeenCalledWith({ id: 7, data: { branch: "fix/old" } });
  });

  it("names a checkout that is not one of the conversation's branches, and links it", async () => {
    useGitStatusStore.getState().setStatus(
      status({
        current_branch: "other/c",
        thread_branches: [
          { name: "feature/a", origin: "provisioned", target_branch: "main", is_current: true },
        ],
      }),
    );
    usePrStatusStore
      .getState()
      .setStatus(
        prStatus({ pr: pr(10, "feature/a"), ci: { state: "failing", checks: [] }, other_prs: [] }),
      );
    const { user } = renderBar();

    // No target and no pull request of its own: those are the conversation's.
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: other/c");
    expect(document.querySelector("[data-branch-pr]")).toBeNull();
    const others = trigger().querySelector("[data-other-branches]")!;
    expect(others).toHaveTextContent("+1");
    expect(others.className).toContain("--acc-red");

    await user.click(trigger());
    expect(document.querySelector("[data-branch-target-field]")).toBeNull();
    expect(document.querySelector("[data-thread-branch='feature/a']")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Link other/c to this conversation" }));
    expect(mocks.linkBranch).toHaveBeenCalledWith({ id: 7, data: { branch: "other/c" } });
  });

  it("offers no link nor copy for a detached checkout", async () => {
    useGitStatusStore.getState().setStatus(
      status({
        current_branch: "(detached)",
        thread_branches: [
          { name: "feature/a", origin: "provisioned", target_branch: "main", is_current: true },
        ],
      }),
    );
    const { user } = renderBar();
    await user.click(trigger());
    expect(screen.getByText("Not one of this conversation's branches")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Link \(detached\)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy branch name" })).toBeNull();
  });

  it("falls back to the live checkout when the snapshot lists no branches", () => {
    useGitStatusStore.getState().setStatus(status({ thread_branches: [] }));
    renderBar();
    expect(trigger()).toHaveAccessibleName("Branch, target and worktree: fix/b → feature/a");
  });
});
