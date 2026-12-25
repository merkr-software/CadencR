import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@/test-utils";
import type { BranchInfo } from "@/api/generated";
import type { WorktreeMode } from "@/lib/worktree-mode";
import { WorktreeButtonGroup } from "./WorktreePopover";

const mocks = vi.hoisted(() => ({
  mockUseListBranches: vi.fn(),
  phone: false,
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.phone }));

vi.mock("@/api/generated", () => ({
  useListBranches: mocks.mockUseListBranches,
}));

function branch(name: string, opts?: { attached?: string | null; local?: boolean }): BranchInfo {
  return {
    name,
    is_local: opts?.local ?? true,
    attached_worktree_path: opts?.attached ?? null,
    attached_feature_id: opts?.attached ? 7 : null,
  } as unknown as BranchInfo;
}

function renderGroup(args: {
  branches: BranchInfo[];
  selectedBranch: string | null;
  mode: WorktreeMode;
  projectPath?: string;
  onModeChange?: () => void;
  onSelectedBranchChange?: () => void;
  enableShortcuts?: boolean;
}): ReturnType<typeof render> {
  mocks.mockUseListBranches.mockReturnValue({
    data: args.branches,
    isLoading: false,
    isError: false,
    error: null,
  });
  return render(
    <WorktreeButtonGroup
      projectId={1}
      defaultBranch="main"
      projectPath={args.projectPath ?? "/repo"}
      mode={args.mode}
      onModeChange={args.onModeChange ?? vi.fn()}
      selectedBranch={args.selectedBranch}
      onSelectedBranchChange={args.onSelectedBranchChange ?? vi.fn()}
      enableShortcuts={args.enableShortcuts}
    />,
  );
}

/**
 * ⌘⌥W. Callers vary `code` to pin that the match is made on `event.key`, not on
 * the QWERTY-physical `event.code` — on AZERTY the labelled W reports `KeyZ`.
 */
function pressCycleShortcut(code = "KeyW"): void {
  fireEvent.keyDown(document.body, { key: "w", metaKey: true, altKey: true, code });
}

/** ⌘⇧D, from wherever the focus is. */
function pressBranchShortcut(code = "KeyD"): void {
  const target = document.activeElement ?? document.body;
  fireEvent.keyDown(target, { key: "D", metaKey: true, shiftKey: true, code });
}

describe("WorktreeButtonGroup", () => {
  afterEach(() => {
    mocks.phone = false;
  });

  it.each([true, false])(
    "names both pickers' shortcuts on hover only where they are bound (%s)",
    async (enableShortcuts) => {
      const { user } = renderGroup({
        branches: [],
        selectedBranch: null,
        mode: "on_branch",
        enableShortcuts,
      });
      await user.hover(screen.getByRole("button", { name: "main" }));
      await screen.findByRole("tooltip", {
        name: "Base branch: main tooltip",
      });
      expect(!!document.querySelector('[data-slot="tooltip-content"] kbd')).toBe(enableShortcuts);

      await user.hover(screen.getByRole("button", { name: "Branch / worktree behavior" }));
      await screen.findByRole("tooltip", {
        name: "Branch / worktree behavior tooltip",
      });
      expect(!!document.querySelector('[data-slot="tooltip-content"] kbd')).toBe(enableShortcuts);
    },
  );

  it("names the branch first, then what the first message will do with it", async () => {
    const { user } = renderGroup({
      branches: [],
      selectedBranch: null,
      mode: "from_branch_worktree",
    });
    const trigger = screen.getByRole("button", { name: "main" });
    expect(trigger).toHaveAccessibleDescription(/Creates a new branch from main/);
    await user.hover(trigger);
    await screen.findByRole("tooltip", { name: "Base branch: main tooltip" });
    expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveTextContent(
      /^Base branch: main\s*Creates a new branch from main/,
    );
  });

  it("opens the branch list in a popover on desktop, its search field focused", async () => {
    const { user } = renderGroup({ branches: [], selectedBranch: null, mode: "on_branch" });
    await user.click(screen.getByRole("button", { name: "main" }));
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveFocus();
    expect(document.querySelector("[data-phone-sheet]")).toBeNull();
  });

  it("opens the branch list in a bottom sheet on phone, without raising the keyboard", async () => {
    mocks.phone = true;
    const onSelectedBranchChange = vi.fn();
    const { user } = renderGroup({
      branches: [branch("feat/x")],
      selectedBranch: null,
      mode: "on_branch",
      onSelectedBranchChange,
    });
    await user.click(screen.getByRole("button", { name: "main" }));

    const sheet = await screen.findByRole("dialog", { name: "Choose a branch" });
    expect(sheet).toHaveAttribute("data-phone-sheet");
    expect(screen.getByPlaceholderText("Search branches…")).not.toHaveFocus();
    await user.click(within(sheet).getByRole("button", { name: "feat/x" }));
    expect(onSelectedBranchChange).toHaveBeenCalledWith("feat/x");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("picks the row the arrow keys reached in the phone sheet's search", async () => {
    mocks.phone = true;
    const onSelectedBranchChange = vi.fn();
    const { user } = renderGroup({
      branches: [branch("feat/x"), branch("feat/y")],
      selectedBranch: null,
      mode: "on_branch",
      onSelectedBranchChange,
    });
    await user.click(screen.getByRole("button", { name: "main" }));
    await user.click(await screen.findByPlaceholderText("Search branches…"));
    await user.keyboard("{ArrowDown}");
    // Enter picks a row, so that row has to show while the field has the focus.
    expect(screen.getByRole("button", { name: "feat/y" }).className).toContain(
      "group-has-[input:focus]/branch-picker:bg-accent",
    );
    expect(screen.getByRole("button", { name: "feat/x" }).className).not.toContain("group-has");
    await user.keyboard("{Enter}");
    expect(onSelectedBranchChange).toHaveBeenCalledWith("feat/y");
  });

  it("forgets the search once closed", async () => {
    const { user } = renderGroup({
      branches: [branch("feat/x"), branch("feat/y")],
      selectedBranch: null,
      mode: "on_branch",
    });
    await user.click(screen.getByRole("button", { name: "main" }));
    await user.type(await screen.findByPlaceholderText("Search branches…"), "zzz");
    expect(screen.getByText("No matching branches.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText("Search branches…")).toBeNull();

    await user.click(screen.getByRole("button", { name: "main" }));
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveValue("");
    expect(screen.queryByText("No matching branches.")).toBeNull();
  });

  it("loads branch metadata for an externally selected branch", () => {
    renderGroup({
      branches: [branch("feat/attached", { attached: "/tmp/wt" })],
      selectedBranch: "feat/attached",
      mode: "branch_worktree",
    });
    expect(mocks.mockUseListBranches).toHaveBeenLastCalledWith(
      { project_id: 1 },
      { query: { enabled: true } },
    );
  });

  it("shows the current mode label in the mode segment", () => {
    renderGroup({ branches: [], selectedBranch: null, mode: "on_branch" });
    expect(screen.getByRole("button", { name: /branch \/ worktree behavior/i })).toHaveTextContent(
      "On branch",
    );
  });

  it("labels the worktree mode 'Reuse worktree' for a branch that already has one", () => {
    renderGroup({
      branches: [branch("feat/attached", { attached: "/tmp/wt" })],
      selectedBranch: "feat/attached",
      mode: "branch_worktree",
    });
    expect(screen.getByRole("button", { name: /branch \/ worktree behavior/i })).toHaveTextContent(
      "Reuse worktree",
    );
  });

  it("lists every explicit behavior and disables worktree-for-default-branch", async () => {
    const { user } = renderGroup({ branches: [], selectedBranch: null, mode: "on_branch" });
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));

    // Row labels unique to the menu (the trigger already shows "On branch").
    expect(await screen.findByText("From branch")).toBeInTheDocument();
    expect(screen.getByText("From branch with worktree")).toBeInTheDocument();
    // The default branch can't be moved into a dedicated worktree.
    const worktreeRow = screen.getByText("New worktree").closest("button");
    expect(worktreeRow).toBeDisabled();
  });

  it("disables the worktree mode for a non-default branch checked out at the project path", async () => {
    // Repro: the project path was switched to `toto`, which the user then picks
    // in the selector. Its worktree attachment equals the project path, so
    // "reuse/new worktree" must be off even though it isn't the default branch.
    const { user } = renderGroup({
      branches: [branch("toto", { attached: "/repo" })],
      selectedBranch: "toto",
      mode: "on_branch",
      projectPath: "/repo",
    });
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));
    const worktreeRow = (await screen.findByText("New worktree")).closest("button");
    expect(worktreeRow).toBeDisabled();
  });

  it("selects a mode from the menu", async () => {
    const onModeChange = vi.fn();
    const { user } = renderGroup({
      branches: [],
      selectedBranch: null,
      mode: "on_branch",
      onModeChange,
    });
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));
    await user.click(await screen.findByText("From branch with worktree"));
    expect(onModeChange).toHaveBeenCalledWith("from_branch_worktree");
  });

  it("cycles to the next behavior on ⌘⌥W", () => {
    const onModeChange = vi.fn();
    renderGroup({
      branches: [branch("feat/x")],
      selectedBranch: "feat/x",
      mode: "on_branch",
      onModeChange,
    });
    pressCycleShortcut();
    expect(onModeChange).toHaveBeenCalledWith("branch_worktree");
  });

  it("matches on the labelled W, not the QWERTY-physical key (AZERTY)", () => {
    const onModeChange = vi.fn();
    renderGroup({
      branches: [branch("feat/x")],
      selectedBranch: "feat/x",
      mode: "on_branch",
      onModeChange,
    });
    pressCycleShortcut("KeyZ");
    expect(onModeChange).toHaveBeenCalledWith("branch_worktree");
  });

  it("skips a behavior the picker greys out", () => {
    // No pick, so the effective branch is the one checked out at the project
    // path — "New worktree" is disabled, and the cycle must step over it.
    const onModeChange = vi.fn();
    renderGroup({ branches: [], selectedBranch: null, mode: "on_branch", onModeChange });
    pressCycleShortcut();
    expect(onModeChange).toHaveBeenCalledWith("from_branch");
  });

  it("does not bind the cycle shortcut when the host opts out", () => {
    const onModeChange = vi.fn();
    renderGroup({
      branches: [branch("feat/x")],
      selectedBranch: "feat/x",
      mode: "on_branch",
      onModeChange,
      enableShortcuts: false,
    });
    pressCycleShortcut();
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it("opens the branch list on ⌘⇧D, its search field focused, and closes it", async () => {
    renderGroup({ branches: [branch("feat/x")], selectedBranch: null, mode: "on_branch" });
    pressBranchShortcut();
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveFocus();
    pressBranchShortcut();
    await waitFor(() => expect(screen.queryByPlaceholderText("Search branches…")).toBeNull());
    // Matched on the labelled D, which other layouts put elsewhere.
    pressBranchShortcut("KeyH");
    expect(await screen.findByPlaceholderText("Search branches…")).toHaveFocus();
  });

  it("does not open the branch list on ⌘⇧D when the host opts out", () => {
    renderGroup({
      branches: [],
      selectedBranch: null,
      mode: "on_branch",
      enableShortcuts: false,
    });
    pressBranchShortcut();
    expect(screen.queryByPlaceholderText("Search branches…")).toBeNull();
  });

  it("advertises the cycle shortcut in the menu footer, and hides it when opted out", async () => {
    const { user, rerender } = renderGroup({
      branches: [],
      selectedBranch: null,
      mode: "on_branch",
    });
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));
    expect(await screen.findByText("Cycle")).toBeInTheDocument();

    rerender(
      <WorktreeButtonGroup
        projectId={1}
        defaultBranch="main"
        projectPath="/repo"
        mode="on_branch"
        onModeChange={vi.fn()}
        selectedBranch={null}
        onSelectedBranchChange={vi.fn()}
        enableShortcuts={false}
      />,
    );
    expect(screen.queryByText("Cycle")).not.toBeInTheDocument();
  });

  it("spells out that an on_branch switch is deferred until the first message", async () => {
    // Regression for #61: picking a different branch in the pre-prompt chip
    // must not imply the switch already happened — the checkout is deferred to
    // send, so the chip surfaces a future-tense hint in both popovers.
    const { user } = renderGroup({
      branches: [branch("develop")],
      selectedBranch: "develop",
      mode: "on_branch",
    });
    // Mode popover (stays open while reading behaviors).
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));
    expect(
      await screen.findByText("Switches the project to develop when you send your first message."),
    ).toBeInTheDocument();
  });

  it("does not show a deferral hint when staying on the current branch", async () => {
    const { user } = renderGroup({ branches: [], selectedBranch: null, mode: "on_branch" });
    await user.click(screen.getByRole("button", { name: /branch \/ worktree behavior/i }));
    expect(await screen.findByText("From branch")).toBeInTheDocument();
    expect(screen.queryByText(/when you send your first message/i)).not.toBeInTheDocument();
  });

  it("steers the mode to reuse when picking a branch that has a worktree", async () => {
    const onModeChange = vi.fn();
    const { user } = renderGroup({
      branches: [branch("feat/attached", { attached: "/tmp/wt" })],
      selectedBranch: null,
      mode: "from_branch_worktree",
      onModeChange,
    });
    await user.click(screen.getByRole("button", { name: /^main$|^branch$/i }));
    await user.click(await screen.findByText("feat/attached"));
    expect(onModeChange).toHaveBeenCalledWith("branch_worktree");
  });

  it("pulses once when a reuse selection lands after mount", () => {
    const { rerender } = renderGroup({
      branches: [branch("feat/attached", { attached: "/tmp/wt" })],
      selectedBranch: null,
      mode: "on_branch",
    });
    expect(document.querySelector(".worktree-reuse-flash")).toBeNull();

    mocks.mockUseListBranches.mockReturnValue({
      data: [branch("feat/attached", { attached: "/tmp/wt" })],
      isLoading: false,
      isError: false,
      error: null,
    });
    rerender(
      <WorktreeButtonGroup
        projectId={1}
        defaultBranch="main"
        projectPath="/repo"
        mode="branch_worktree"
        onModeChange={vi.fn()}
        selectedBranch="feat/attached"
        onSelectedBranchChange={vi.fn()}
      />,
    );
    expect(document.querySelector(".worktree-reuse-flash")).not.toBeNull();

    rerender(
      <WorktreeButtonGroup
        projectId={1}
        defaultBranch="main"
        projectPath="/repo"
        mode="on_branch"
        onModeChange={vi.fn()}
        selectedBranch={null}
        onSelectedBranchChange={vi.fn()}
      />,
    );
    expect(document.querySelector(".worktree-reuse-flash")).toBeNull();
  });

  it("does not pulse when the selected branch needs a new worktree", () => {
    const { rerender } = renderGroup({
      branches: [branch("feat/new")],
      selectedBranch: null,
      mode: "on_branch",
    });

    rerender(
      <WorktreeButtonGroup
        projectId={1}
        defaultBranch="main"
        projectPath="/repo"
        mode="branch_worktree"
        onModeChange={vi.fn()}
        selectedBranch="feat/new"
        onSelectedBranchChange={vi.fn()}
      />,
    );

    expect(document.querySelector(".worktree-reuse-flash")).toBeNull();
  });
});
