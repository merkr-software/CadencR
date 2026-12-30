import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen, within } from "@/test-utils";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { AgentSessionProvider } from "../agent-session-context";
import { LaunchRow } from "./LaunchRow";

const settings = vi.hoisted(() => ({ current: {} as Record<string, string>, setup: "" }));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureSettings: () => ({
    data: Object.entries(settings.current).map(([key, value]) => ({ key, value })),
  }),
  useGetProjectSettings: () => ({ data: [{ key: "setup_worktree", value: settings.setup }] }),
}));
vi.mock("@/hooks/useProjectGit", () => ({ useProjectGit: () => ({ branch: "main" }) }));

const COMMANDS = ["pnpm install", "pnpm build", "cp ../.env ."];
const PROMPT = { id: "p1", type: "user_message", content: "build it" } as const;

function setSession(patch: Partial<SessionEntry>): void {
  useWsSessionStore.setState((state) => ({
    sessions: { s1: { ...(state.sessions.s1 ?? createSessionEntry()), ...patch } },
  }));
}

function launchRow(live: boolean) {
  return (
    <AgentSessionProvider
      value={{
        wsSessionId: "s1",
        featureId: 1,
        projectId: 1,
        sendPrompt: () => {},
        openModelPicker: () => {},
      }}
    >
      <LaunchRow live={live} clock={null} spaceBelow={16} />
    </AgentSessionProvider>
  );
}

const graph = () => screen.getByRole("list", { name: "Conversation launch" });
const steps = () =>
  within(graph())
    .getAllByRole("listitem")
    .map((step) => step.textContent);

describe("LaunchRow", () => {
  beforeEach(() => {
    settings.current = {};
    settings.setup = "";
    useWsSessionStore.setState({ sessions: {} });
    setSession({ rootBlocks: [PROMPT] });
  });

  it("shows the folder and the agent's progress without a worktree", () => {
    setSession({ launchWorkspace: "project" });
    render(launchRow(true));
    expect(steps()).toEqual(["Project foldermain", "AgentStarting"]);

    act(() => setSession({ rootBlocks: [{ ...PROMPT, promptDeliveryState: "received_agent" }] }));
    expect(screen.getByRole("status")).toHaveTextContent("Reading your prompt");
  });

  it("turns no ring around the agent's logo, waiting or started", () => {
    const agentMark = () =>
      within(graph()).getAllByRole("listitem").at(-1)?.querySelector(".launch-node");
    setSession({ launchWorkspace: "worktree" });
    render(launchRow(true));
    expect(agentMark()).toHaveAttribute("data-state", "pending");
    expect(agentMark()?.querySelector(".launch-ring")).toBeNull();

    act(() => setSession({ worktreeStatus: "ready", worktreeBranch: "feature/a" }));
    expect(agentMark()).toHaveAttribute("data-state", "active");
    expect(agentMark()?.querySelector(".launch-ring")).toBeNull();
  });

  it("goes from the branch left behind to the setup and the agent", () => {
    setSession({ launchWorkspace: "worktree" });
    render(launchRow(true));
    expect(steps()).toEqual(["main", "Creating the worktree", "AgentWaiting for the worktree"]);

    act(() =>
      setSession({
        worktreeStatus: "setup_running",
        worktreeBranch: "feature/a",
        worktreeBase: "main",
        worktreeSetupRun: { commands: COMMANDS, startedAtMs: Date.now(), endedAtMs: null },
        worktreeSetupReached: 1,
        worktreeSetupOutput: ["$ pnpm build", "compiled 12 modules"],
      }),
    );
    expect(within(graph()).getByText("Setting up")).toBeInTheDocument();
    expect(within(graph()).getByText("2 of 3")).toBeInTheDocument();
    expect(within(graph()).getByText("compiled 12 modules")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Starting");
  });

  it("shows the setup to come, so nothing moves the agent when it starts", () => {
    settings.setup = COMMANDS.join("\n");
    setSession({ launchWorkspace: "worktree" });
    render(launchRow(true));
    const before = steps();
    expect(before).toEqual([
      "main",
      "Creating the worktree",
      "Setup",
      ...COMMANDS,
      "AgentWaiting for the worktree",
    ]);

    act(() =>
      setSession({
        worktreeStatus: "setup_running",
        worktreeBranch: "feature/a",
        worktreeBase: "main",
        worktreeSetupRun: { commands: COMMANDS, startedAtMs: Date.now(), endedAtMs: null },
      }),
    );
    expect(steps()).toHaveLength(before.length);
  });

  it("keeps its line's shape when the setup ends", () => {
    const run = { commands: COMMANDS, startedAtMs: 1_000, endedAtMs: null };
    setSession({
      worktreeStatus: "setup_running",
      worktreeBranch: "feature/a",
      worktreeBase: "main",
      worktreeSetupRun: run,
      worktreeSetupReached: 1,
    });
    render(launchRow(false));
    const line = screen.getByRole("button", { name: /Worktree created/ });
    expect(line).toHaveTextContent(/^Worktree createdfeature\/aSetting up2 of 3/);
    // The command is a tooltip: its length would move what follows.
    expect(within(line).getByTitle("pnpm build")).not.toHaveTextContent("pnpm build");

    act(() =>
      setSession({ worktreeStatus: "ready", worktreeSetupRun: { ...run, endedAtMs: 9_000 } }),
    );
    expect(line).toHaveTextContent(/^Worktree createdfeature\/aSet.*Setup complete8s$/);
  });

  it("plays its entrance once, whatever comes in the line later", () => {
    setSession({
      worktreeStatus: "setup_running",
      worktreeBranch: "feature/a",
      worktreeBase: "main",
      worktreeSetupRun: { commands: COMMANDS, startedAtMs: 1_000, endedAtMs: null },
    });
    const { rerender } = render(launchRow(true));
    rerender(launchRow(false));
    const label = screen
      .getByRole("button", { name: /Worktree created/ })
      .querySelector(".launch-record-place-label") as Element;
    const entering = () => label.closest("[data-entering]");
    const endAnimation = (animationName: string) => {
      const event = createEvent.animationEnd(label);
      Object.defineProperty(event, "animationName", { value: animationName });
      fireEvent(label, event);
    };

    endAnimation("fade-in");
    expect(entering()).not.toBeNull();
    endAnimation("launch-record-label");
    expect(entering()).toBeNull();
  });

  it("folds to one line that opens the commands and their output", async () => {
    settings.current = {
      worktree_setup_step: "ready",
      worktree_branch: "feature/a",
      worktree_forked_from: "main",
      worktree_setup_run: JSON.stringify({
        commands: COMMANDS,
        started_at_ms: 1_000,
        ended_at_ms: 9_000,
      }),
      worktree_setup_log: "$ pnpm install\nresolved 12 packages",
    };
    const { user } = render(launchRow(false));
    const line = screen.getByRole("button", { name: /Worktree created/ });
    expect(line).toHaveTextContent("Worktree createdfeature/aSetup complete8s");
    expect(line).toHaveAttribute("aria-expanded", "false");

    await user.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    for (const command of COMMANDS) {
      expect(within(graph()).getByText(command)).toBeInTheDocument();
    }
    expect(screen.getByText(/resolved 12 packages/)).toBeInTheDocument();
  });

  it("offers to retry a setup that failed", async () => {
    const retry = vi.spyOn(useWsSessionStore.getState(), "retryWorktreeSetup");
    setSession({
      worktreeStatus: "setup_error",
      worktreeError: "exited with status 1",
      worktreeSetupRun: { commands: COMMANDS, startedAtMs: 1_000, endedAtMs: null },
      worktreeSetupReached: 1,
    });
    const { user } = render(launchRow(false));
    expect(screen.getByRole("button", { name: /Setup failed/ })).toHaveTextContent(
      /Setup failed2 of 3exited with status 1$/,
    );
    await user.click(screen.getByRole("button", { name: "Retry setup" }));
    expect(retry).toHaveBeenCalledWith("s1");
  });

  it("leaves nothing behind in the project folder", () => {
    render(launchRow(false));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
