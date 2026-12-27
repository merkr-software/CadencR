import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, render, screen, within } from "@/test-utils";
import { useWorktreeSetup, type WorktreeSetupInput } from "@/hooks/useWorktreeSetup";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { WorktreeSetupHeader } from "./WorktreeSetupHeader";
import { WorktreeSetupDetailsPanel } from "./WorktreeSetupSection";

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

/** The summary line and the details it opens, as the conversation's header puts them. */
function WorktreeSetupSection(props: WorktreeSetupInput) {
  const setup = useWorktreeSetup(props);
  if (!setup) return null;
  return (
    <>
      <WorktreeSetupHeader {...setup.header} />
      {setup.header.isOpen && <WorktreeSetupDetailsPanel {...setup.details} />}
    </>
  );
}

describe("WorktreeSetupSection", () => {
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

  it("renders nothing when no step is set", () => {
    mockGetSettings.mockReturnValue({ data: null });
    const { container } = render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders worktree setup section when step is present", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "done",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "feature/my-branch",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByRole("button", { name: /worktree setup/i })).toBeInTheDocument();
  });

  it("shows ready badge when step is done", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "done",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "feature/test",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("ready")).toBeInTheDocument();
  });

  it("keeps removed-worktree details collapsed until the setup row is opened", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "done",
        worktree_branch: "feature/test",
      }),
    });
    mockListWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          worktree_path: "/repo/missing",
          worktree_branch: "feature/test",
          is_default_branch: false,
          is_main_worktree: false,
          directory_exists: false,
          branch_exists: true,
          live: false,
        },
      ],
      isLoading: false,
      error: null,
    });

    render(<WorktreeSetupSection featureId={1} projectId={1} />);

    expect(screen.getByText("removed")).toBeInTheDocument();
    expect(screen.getByText("Folder removed; branch still exists")).toBeInTheDocument();
    expect(
      screen.queryByText(/Cadencr is using the project folder instead/i),
    ).not.toBeInTheDocument();

    await act(async () => screen.getByRole("button", { name: /worktree setup/i }).click());

    expect(screen.getByText(/Cadencr is using the project folder instead/i)).toBeInTheDocument();
  });

  it("reports details when both the worktree folder and branch were removed", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({ worktree_setup_step: "done", worktree_branch: "feature/test" }),
    });
    mockListWorktrees.mockReturnValue({
      data: [
        {
          feature_id: 1,
          worktree_path: "/repo/missing",
          worktree_branch: "feature/test",
          is_default_branch: false,
          is_main_worktree: false,
          directory_exists: false,
          branch_exists: false,
          live: false,
        },
      ],
      isLoading: false,
      error: null,
    });

    render(<WorktreeSetupSection featureId={1} projectId={1} />);

    expect(screen.getByText("Folder and branch removed")).toBeInTheDocument();
    expect(screen.queryByText(/was also removed/i)).not.toBeInTheDocument();

    await act(async () => screen.getByRole("button", { name: /worktree setup/i }).click());

    expect(screen.getByText(/was also removed/i)).toBeInTheDocument();
  });

  it("shows error badge when step is error", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "error",
        worktree_setup_log: "",
        worktree_setup_error: "Setup failed",
        worktree_branch: "",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("setup failed")).toBeInTheDocument();
  });

  it("keeps a persisted setup error collapsed on mount", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_error",
        worktree_setup_log: "fnm: command not found",
        worktree_setup_error: "Setup failed",
        worktree_branch: "feature/my-branch",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("setup failed")).toBeInTheDocument();
    expect(queryDetails()).not.toBeInTheDocument();
    expect(screen.queryByText("fnm: command not found")).not.toBeInTheDocument();
  });

  it("exposes the full branch and the setup error as tooltips while collapsed", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_error",
        worktree_setup_log: "",
        worktree_setup_error: "Command `pnpm i` exited with status 1",
        worktree_branch: "feature/a-very-long-branch-name",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByRole("button", { name: /worktree setup/i })).toHaveAttribute(
      "title",
      "feature/a-very-long-branch-name",
    );
    expect(screen.getByTitle("Command `pnpm i` exited with status 1")).toHaveTextContent(
      "setup failed",
    );
  });

  it("does not surface a stale setup error once the worktree is ready", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "ready",
        worktree_setup_log: "",
        worktree_setup_error: "Old failure",
        worktree_branch: "feature/my-branch",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("ready")).toBeInTheDocument();
    expect(screen.queryByTitle("Old failure")).not.toBeInTheDocument();
  });

  it("reflects the disclosure state on the toggle button", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({ worktree_setup_step: "ready", worktree_branch: "feature/my-branch" }),
    });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} />);
    const toggle = screen.getByRole("button", { name: /worktree setup/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(getDetails()).toBeInTheDocument();
  });

  it("keeps a persisted setup error collapsed after settings load", () => {
    mockGetSettings.mockReturnValueOnce({ data: null }).mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_error",
        worktree_setup_log: "fnm: command not found",
        worktree_setup_error: "Setup failed",
        worktree_branch: "feature/my-branch",
      }),
    });
    const { rerender } = render(<WorktreeSetupSection featureId={1} projectId={1} />);

    rerender(<WorktreeSetupSection featureId={1} projectId={1} />);

    expect(screen.getByText("setup failed")).toBeInTheDocument();
    expect(queryDetails()).not.toBeInTheDocument();
    expect(screen.queryByText("fnm: command not found")).not.toBeInTheDocument();
  });

  it("keeps setup details collapsed while setup runs and completes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setSession({ worktreeStatus: "created", worktreeBranch: "feat/test" });
      render(<WorktreeSetupSection featureId={1} projectId={1} sessionId="s1" />);

      act(() =>
        setSession({
          worktreeStatus: "setup_running",
          worktreeBranch: "feat/test",
          worktreeSetupOutput: ["installing"],
        }),
      );
      expect(screen.getByText("setting up")).toBeInTheDocument();
      expect(queryDetails()).not.toBeInTheDocument();

      act(() =>
        setSession({
          worktreeStatus: "ready",
          worktreeBranch: "feat/test",
          worktreeSetupOutput: ["installing", "done"],
        }),
      );
      expect(screen.getByText("ready")).toBeInTheDocument();
      expect(queryDetails()).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(queryDetails()).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-close when remounting on a 'done' state (old conversation)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Mount fresh with step already 'done' — simulates revisiting an old conversation.
      // The default behavior keeps the section collapsed; we must not toggle anything
      // that would change after 5s.
      mockGetSettings.mockReturnValue({
        data: settingsArray({
          worktree_setup_step: "done",
          worktree_setup_log: "",
          worktree_setup_error: "",
          worktree_branch: "feature/test",
        }),
      });
      render(<WorktreeSetupSection featureId={1} projectId={1} />);
      // Collapsed at mount
      expect(queryDetails()).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      // Still collapsed — no spurious open/close cycle
      expect(queryDetails()).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays folded when a mounted worktree setup fails, and opens on demand", async () => {
    setSession({ worktreeStatus: "ready", worktreeBranch: "feat/test" });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} sessionId="s1" />);
    expect(queryDetails()).not.toBeInTheDocument();

    act(() =>
      setSession({
        worktreeStatus: "setup_error",
        worktreeBranch: "feat/test",
        worktreeSetupOutput: ["pnpm install failed"],
        worktreeError: "Command `pnpm install` exited with status 1",
      }),
    );

    expect(screen.getByText("setup failed")).toBeInTheDocument();
    expect(queryDetails()).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    expect(getDetails()).toBeInTheDocument();
    expect(screen.getByText("Command `pnpm install` exited with status 1")).toBeInTheDocument();
  });

  it("says a worktree was not created, with nothing to set up again", async () => {
    setSession({
      worktreeStatus: "create_error",
      worktreeBranch: "feat/test",
      worktreeError: "Permission denied",
    });
    const { user } = render(
      <WorktreeSetupSection featureId={1} projectId={1} sessionId="s1" onRetrySetup={() => {}} />,
    );
    expect(screen.getByTitle("Permission denied")).toHaveTextContent("not created");
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    expect(getDetails()).toHaveTextContent("Worktree not created");
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
  });

  it("renders setup log with terminal styling in ws mode", async () => {
    setSession({
      worktreeStatus: "ready",
      worktreeBranch: "feat/test",
      worktreeSetupOutput: ["installing deps", "all done"],
    });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} sessionId="s1" />);
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    const logEl = screen.getByText(
      (_, el) => el?.tagName === "PRE" && el.textContent === "installing deps\nall done",
    );
    expect(screen.getByText("Setup output")).toBeInTheDocument();
    expect(logEl.parentElement?.className).toContain("bg-[var(--block-bash-body-bg)]");
  });

  it("falls back to persisted setup log when ws resume has no output", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "ready",
        worktree_setup_log: "pnpm install\ncompleted",
        worktree_setup_error: "",
        worktree_branch: "feat/resume",
      }),
    });
    setSession({ worktreeStatus: "ready", worktreeBranch: "feat/resume" });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} sessionId="s1" />);
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    expect(
      screen.getByText(
        (_, el) => el?.tagName === "PRE" && el.textContent === "pnpm install\ncompleted",
      ),
    ).toBeInTheDocument();
  });

  it("maps DB 'ready' value to done badge (not running)", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "ready",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "feature/ready-branch",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("ready")).toBeInTheDocument();
    expect(screen.queryByText("setting up")).not.toBeInTheDocument();
  });

  it("maps DB 'setup_running' value to running badge", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_running",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("setting up")).toBeInTheDocument();
  });

  it("maps DB 'setup_error' value to error badge", () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_error",
        worktree_setup_log: "",
        worktree_setup_error: "something broke",
        worktree_branch: "",
      }),
    });
    render(<WorktreeSetupSection featureId={1} projectId={1} />);
    expect(screen.getByText("setup failed")).toBeInTheDocument();
  });

  it("shows the failure and the log when expanded after setup fails", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "setup_error",
        worktree_setup_log: "fnm: command not found",
        worktree_branch: "feature/my-branch",
      }),
    });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} />);
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    expect(within(getDetails()).getByText("Setup failed")).toBeInTheDocument();
    expect(screen.getByText("fnm: command not found")).toBeInTheDocument();
  });

  it("expands on header click to show steps", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "done",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "feature/test",
      }),
    });
    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} />);
    await user.click(screen.getByRole("button", { name: /worktree setup/i }));
    expect(getDetails()).toBeInTheDocument();
  });

  it("copies branch name from a dedicated header button without toggling the section", async () => {
    mockGetSettings.mockReturnValue({
      data: settingsArray({
        worktree_setup_step: "done",
        worktree_setup_log: "",
        worktree_setup_error: "",
        worktree_branch: "feature/add-one-dark-theme",
      }),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    if (!navigator.clipboard) {
      Object.defineProperty(window.navigator, "clipboard", {
        value: { writeText },
        writable: true,
        configurable: true,
      });
    } else {
      vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
    }

    const { user } = render(<WorktreeSetupSection featureId={1} projectId={1} />);
    // Section is collapsed by default when done — steps should not be visible
    expect(queryDetails()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /worktree setup/i })).toHaveClass(
      "text-muted-foreground",
    );

    await user.click(screen.getByRole("button", { name: "Copy branch name" }));

    expect(writeText).toHaveBeenCalledWith("feature/add-one-dark-theme");
    expect(screen.getByRole("button", { name: "Copied branch name" })).toBeInTheDocument();
    // stopPropagation prevents expanding the collapsed section
    expect(queryDetails()).not.toBeInTheDocument();

    vi.restoreAllMocks();
  });
});
