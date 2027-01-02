import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, render, screen, within } from "@/test-utils";
import { useWorktreeSetup, type WorktreeSetupInput } from "@/hooks/useWorktreeSetup";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { BranchBar } from "./BranchBar";

const { mockGetSettings, mockListWorktrees } = vi.hoisted(() => ({
  mockGetSettings: vi.fn<() => { data: unknown }>(() => ({ data: null })),
  mockListWorktrees: vi.fn(() => ({
    data: [
      {
        feature_id: 1,
        worktree_path: "/repo/worktree",
        worktree_branch: "feature/test",
        is_default_branch: false,
        is_main_worktree: false,
        directory_exists: true,
        branch_exists: true,
        live: true,
      },
    ],
    isLoading: false,
    error: null,
  })),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureSettings: mockGetSettings,
  useListFeatureWorktrees: mockListWorktrees,
}));

function settingsArray(obj: Record<string, string>) {
  return Object.entries(obj).map(([key, value]) => ({ key, value }));
}

function setSession(patch: Partial<SessionEntry>): void {
  useWsSessionStore.setState({ sessions: { s1: { ...createSessionEntry(), ...patch } } });
}

const DETAILS = { name: "Conversation launch" };
const getDetails = () => screen.getByRole("list", DETAILS);
const queryDetails = () => screen.queryByRole("list", DETAILS);

/** The header's branch line for a worktree; its setup is a page of the menu. */
function WorktreeLine(props: WorktreeSetupInput) {
  const worktree = useWorktreeSetup(props);
  return worktree && <BranchBar featureId={1} projectId={1} worktree={worktree} />;
}

type User = ReturnType<typeof render>["user"];

const trigger = () => screen.getByRole("button", { name: /^Branch, target and worktree/ });

async function openSetup(user: User): Promise<void> {
  await user.click(trigger());
  await user.click(document.querySelector("[data-worktree-setup-row]")!);
}

function setSettings(settings: Record<string, string>): void {
  mockGetSettings.mockReturnValue({ data: settingsArray(settings) });
}

function setRemoved(branchExists: boolean): void {
  setSettings({ worktree_setup_step: "done", worktree_branch: "feature/test" });
  mockListWorktrees.mockReturnValue({
    data: [
      {
        feature_id: 1,
        worktree_path: "/repo/missing",
        worktree_branch: "feature/test",
        is_default_branch: false,
        is_main_worktree: false,
        directory_exists: false,
        branch_exists: branchExists,
        live: false,
      },
    ],
    isLoading: false,
    error: null,
  });
}

describe("worktree in the branch line", () => {
  beforeEach(() => {
    mockListWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          worktree_path: "/repo/worktree",
          worktree_branch: "feature/test",
          is_default_branch: false,
          is_main_worktree: false,
          directory_exists: true,
          branch_exists: true,
          live: true,
        },
      ],
      isLoading: false,
      error: null,
    });
  });

  it("is nothing without a worktree", () => {
    mockGetSettings.mockReturnValue({ data: null });
    const { container } = render(<WorktreeLine featureId={1} projectId={1} />);
    expect(container.firstChild).toBeNull();
  });

  it.each(["done", "ready"])("has no badge once ready (saved as %s)", (step) => {
    setSettings({
      worktree_setup_step: step,
      worktree_setup_error: "Old failure",
      worktree_branch: "feature/my-branch",
    });
    render(<WorktreeLine featureId={1} projectId={1} />);
    expect(trigger()).toHaveTextContent("feature/my-branch");
    expect(document.querySelector("[data-worktree-status]")).toBeNull();
    expect(screen.queryByTitle("Old failure")).not.toBeInTheDocument();
  });

  it.each([
    ["setup_running", "setting up"],
    ["setup_error", "setup failed"],
    ["error", "setup failed"],
  ])("says a saved %s is %s, even without a branch", (step, badge) => {
    setSettings({ worktree_setup_step: step, worktree_branch: "" });
    render(<WorktreeLine featureId={1} projectId={1} />);
    expect(screen.getByText(badge)).toBeInTheDocument();
    expect(trigger()).toHaveTextContent("Worktree");
  });

  it.each([
    [true, "Folder removed; branch still exists", /still exists\. Cadencr is using the project/],
    [false, "Folder and branch removed", /was also removed/],
  ])("says a worktree is gone (branch left: %s), and why in the menu", async (left, line, why) => {
    setRemoved(left);
    const { user } = render(<WorktreeLine featureId={1} projectId={1} />);
    expect(screen.getByText("removed")).toBeInTheDocument();
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.queryByText(why)).not.toBeInTheDocument();
    await user.click(trigger());
    expect(screen.getByText(why)).toBeInTheDocument();
  });

  it("gives a setup's error as the badge's tooltip, its log only on demand", async () => {
    setSettings({
      worktree_setup_step: "setup_error",
      worktree_setup_log: "fnm: command not found",
      worktree_setup_error: "Command `pnpm i` exited with status 1",
      worktree_branch: "feature/my-branch",
    });
    const { user } = render(<WorktreeLine featureId={1} projectId={1} />);
    expect(screen.getByTitle("Command `pnpm i` exited with status 1")).toHaveTextContent(
      "setup failed",
    );
    expect(queryDetails()).not.toBeInTheDocument();
    expect(screen.queryByText("fnm: command not found")).not.toBeInTheDocument();

    await openSetup(user);
    expect(within(getDetails()).getByText("Setup failed")).toBeInTheDocument();
    expect(screen.getByText("fnm: command not found")).toBeInTheDocument();
  });

  it("never opens by itself while a setup runs, completes or fails", () => {
    setSession({ worktreeStatus: "created", worktreeBranch: "feat/test" });
    render(<WorktreeLine featureId={1} projectId={1} sessionId="s1" />);
    act(() => setSession({ worktreeStatus: "setup_running", worktreeBranch: "feat/test" }));
    expect(screen.getByText("setting up")).toBeInTheDocument();
    act(() => setSession({ worktreeStatus: "ready", worktreeBranch: "feat/test" }));
    expect(document.querySelector("[data-worktree-status]")).toBeNull();
    act(() =>
      setSession({
        worktreeStatus: "setup_error",
        worktreeBranch: "feat/test",
        worktreeError: "Command `pnpm install` exited with status 1",
      }),
    );
    expect(screen.getByText("setup failed")).toBeInTheDocument();
    expect(queryDetails()).not.toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("retries a failed setup", async () => {
    setSession({ worktreeStatus: "setup_error", worktreeBranch: "feat/test", worktreeError: "no" });
    const retry = vi.fn();
    const { user } = render(
      <WorktreeLine featureId={1} projectId={1} sessionId="s1" onRetrySetup={retry} />,
    );
    await openSetup(user);
    await user.click(screen.getByRole("button", { name: "Retry setup" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("says a worktree was not created, with nothing to set up again", async () => {
    setSession({
      worktreeStatus: "create_error",
      worktreeBranch: "feat/test",
      worktreeError: "Permission denied",
    });
    const { user } = render(
      <WorktreeLine featureId={1} projectId={1} sessionId="s1" onRetrySetup={() => {}} />,
    );
    expect(screen.getByTitle("Permission denied")).toHaveTextContent("not created");
    await openSetup(user);
    expect(getDetails()).toHaveTextContent("Worktree not created");
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
  });

  it("shows the live setup output, else the saved one", async () => {
    setSettings({
      worktree_setup_step: "ready",
      worktree_setup_log: "pnpm install\ncompleted",
      worktree_branch: "feat/resume",
    });
    setSession({ worktreeStatus: "ready", worktreeBranch: "feat/resume" });
    const { user } = render(<WorktreeLine featureId={1} projectId={1} sessionId="s1" />);
    await openSetup(user);
    const log = (text: string) =>
      screen.getByText((_, el) => el?.tagName === "PRE" && el.textContent === text);
    expect(log("pnpm install\ncompleted")).toBeInTheDocument();
    act(() =>
      setSession({
        worktreeStatus: "ready",
        worktreeBranch: "feat/resume",
        worktreeSetupOutput: ["installing deps", "all done"],
      }),
    );
    expect(
      await screen.findByText(
        (_, el) => el?.tagName === "PRE" && el.textContent === "installing deps\nall done",
      ),
    ).toBeInTheDocument();
  });

  it("copies the branch without opening the menu", async () => {
    setSettings({ worktree_setup_step: "done", worktree_branch: "feature/add-one-dark-theme" });
    const { user } = render(<WorktreeLine featureId={1} projectId={1} />);
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(screen.getByRole("button", { name: "Copy branch name" }));
    expect(writeText).toHaveBeenCalledWith("feature/add-one-dark-theme");
    expect(screen.getByRole("button", { name: "Copied branch name" })).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    writeText.mockRestore();
  });
});
