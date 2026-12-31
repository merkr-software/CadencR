import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { toast } from "@/lib/toast";
import { act, createTestQueryClient, screen, waitFor } from "@/test-utils";
import * as apiClient from "@/api/client";
import {
  getGetWorkspaceSettingQueryKey,
  type MeshNode,
  type PlacementEntry,
  type SetSettingRequest,
  type SettingValueResponse,
  type VirtualSkillPayload,
} from "@/api/generated";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { endLaunchPlan, registerLaunchPlanner } from "@/lib/mesh/launch-plan";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import { focusInSkillWizard } from "./skill-wizard-focus";
import { useVirtualSkillWizard } from "./useVirtualSkillWizard";
import { VirtualSkillWizard } from "./VirtualSkillWizard";
import {
  emptyWorkspaceSettings,
  renderWithQueries,
  seedWorkspaceSetting,
  startPendingQuery,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  emptyWorkspaceSettings,
  unsetSettings(
    CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY,
    "virtual_skill_config.review",
    "virtual_skill_config.handoff",
    "virtual_skill_config.parallelize",
  ),
);
beforeEach(rejectApiRequests);

const {
  mockUseListVirtualSkills,
  mockAgentCatalog,
  mockSetWorkspaceSetting,
  mockUseListMeshNodes,
  mockPlaceTask,
} = vi.hoisted(() => ({
  mockUseListVirtualSkills: vi.fn(),
  mockAgentCatalog: vi.fn(),
  mockSetWorkspaceSetting:
    vi.fn<(key: string, body: SetSettingRequest) => Promise<SettingValueResponse>>(),
  mockUseListMeshNodes: vi.fn(),
  mockPlaceTask: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListVirtualSkills: (...args: unknown[]) => mockUseListVirtualSkills(...args),
  useListMeshNodes: (...args: unknown[]) => mockUseListMeshNodes(...args),
  placeTask: (...args: unknown[]) => mockPlaceTask(...args),
  setWorkspaceSetting: (key: string, body: SetSettingRequest) => mockSetWorkspaceSetting(key, body),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => mockAgentCatalog(),
}));

const SKILLS: VirtualSkillPayload[] = [
  {
    command: "cadencr:review",
    description: "Spawn an independent reviewer session on this worktree",
    details: "Starts a separate, read-only reviewer session.",
    argument_hint: "unstaged (default) or branch",
    parameters: {
      agent: true,
      worktrees: ["same", "new", "project"],
      machine_worktrees: ["pushed", "new", "project"],
    },
  },
  {
    command: "cadencr:handoff",
    description: "Transfer this work to a successor session",
    details: "Writes a self-contained brief and hands work to a successor session.",
    argument_hint: "Who to hand off to, or why",
    parameters: {
      agent: true,
      worktrees: ["same", "new", "project"],
      machine_worktrees: ["pushed", "new", "project"],
    },
  },
  {
    command: "cadencr:parallelize",
    description: "Fan out independent sub-tasks into isolated worktrees",
    details: "Spawns one session per sub-task in its own new worktree.",
    argument_hint: "The independent sub-tasks",
    parameters: { agent: true, worktrees: ["new"], machine_worktrees: ["new"] },
  },
  {
    command: "cadencr:status",
    description: "Render the live tree",
    details: "Read-only.",
    argument_hint: null,
    parameters: { agent: false, worktrees: [], machine_worktrees: [] },
  },
];

function meshNode(overrides: Partial<MeshNode> & Pick<MeshNode, "id" | "name">): MeshNode {
  return {
    arch: "aarch64",
    cadencr_version: "0.18.0",
    headless: false,
    is_self: false,
    linked: true,
    online: true,
    os: "macos",
    urls: [],
    urls_from_self: true,
    ...overrides,
  };
}

const MESH: MeshNode[] = [
  meshNode({ id: "node-z", name: "Zed box", online: false }),
  meshNode({ id: "node-b", name: "Linux box" }),
  meshNode({ id: "node-a", name: "Studio", is_self: true }),
];

const AGENT_CATALOG = {
  default_provider: "claude_code",
  providers: [
    {
      id: "claude_code",
      label: "Claude Code",
      status: "available",
      default_model: "sonnet",
      models: [
        {
          id: "sonnet",
          label: "Sonnet",
          supports_effort: true,
          supported_effort_levels: ["low", "high"],
        },
        {
          id: "haiku",
          label: "Haiku",
          supports_effort: false,
        },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      status: "available",
      default_model: "gpt-5",
      models: [
        {
          id: "gpt-5",
          label: "GPT-5",
          supports_effort: true,
          supported_effort_levels: ["medium", "high"],
        },
      ],
      modes: [
        { id: "default", label: "Default" },
        { id: "plan", label: "Plan" },
      ],
    },
  ],
};

/** The wizard as the composer mounts it, plus what a send would deliver. */
const focusPrompt = vi.fn();
const editorRef = { current: { focus: focusPrompt } as unknown as PromptEditorHandle };

function Harness({
  text,
  projectId,
  wsSessionId,
}: {
  text: string;
  projectId?: number;
  wsSessionId?: string;
}): ReactElement {
  const wizard = useVirtualSkillWizard(text, { projectId, providerId: "claude_code", wsSessionId });
  const [sent, setSent] = useState("");
  return (
    <>
      {wizard.canSuggest?.("cadencr:parallelize") && <span>Offer parallelize</span>}
      <VirtualSkillWizard state={wizard.state} editorRef={editorRef} shortcutsEnabled />
      <button
        type="button"
        data-busy-now={wizard.isBusyNow()}
        disabled={wizard.isBusy}
        onClick={() => {
          const outgoing = wizard.decorate(text);
          if (typeof outgoing === "string") setSent(outgoing);
          else void outgoing.then(setSent);
        }}
      >
        send
      </button>
      <output data-testid="sent">{sent}</output>
    </>
  );
}

function seedSkillPreference(
  queryClient: ReturnType<typeof createTestQueryClient>,
  key: string,
  value: string | null,
): void {
  seedWorkspaceSetting(key, value)(queryClient);
}

beforeEach(() => {
  focusPrompt.mockReset();
  mockPlaceTask.mockReset();
  mockSetWorkspaceSetting.mockReset();
  mockSetWorkspaceSetting.mockImplementation(async (_key, body) => ({ value: body.value }));
  mockUseListVirtualSkills.mockReturnValue({
    data: SKILLS,
    isLoading: false,
    isError: false,
  });
  mockUseListMeshNodes.mockReturnValue({
    data: MESH,
    error: null,
    isError: false,
    refetch: vi.fn(),
  });
  mockAgentCatalog.mockReturnValue({
    data: AGENT_CATALOG,
    isLoading: false,
    isError: false,
  });
});

describe("VirtualSkillWizard", () => {
  it("shows the full description and the spawn controls of a configurable skill", () => {
    render(<Harness text="/cadencr:review branch" />);
    expect(screen.getByRole("region", { name: "Configure /cadencr:review" })).toBeInTheDocument();
    expect(screen.getByText(/Starts a separate, read-only reviewer session\./)).toBeInTheDocument();
    expect(screen.getByText("unstaged (default) or branch")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /the agent picks/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: Same worktree" }),
    ).toBeInTheDocument();
  });

  it("renders nothing for a skill without parameters or a plain prompt", () => {
    const { rerender } = render(<Harness text="/cadencr:status" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    rerender(<Harness text="review this please" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("waits for a complete skill name: a partial one mounts nothing", () => {
    render(<Harness text="/cadencr:rev" />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it("states that the skill catalog is loading", () => {
    mockUseListVirtualSkills.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });
    render(<Harness text="/cadencr:review" />);
    expect(screen.getByText("Loading /cadencr:review…")).toBeInTheDocument();
  });

  it("states when the skill's saved preference is loading", async () => {
    const queryClient = createTestQueryClient();
    const resolveSetting = startPendingQuery<SettingValueResponse>(
      queryClient,
      getGetWorkspaceSettingQueryKey("virtual_skill_config.review"),
    );

    renderWithQueries(emptyWorkspaceSettings, unsetSettings("claude_bypass_permissions_enabled"))(
      <Harness text="/cadencr:review branch" />,
      { queryClient },
    );

    expect(screen.getByText("Loading /cadencr:review…")).toBeInTheDocument();

    await act(async () => {
      await resolveSetting({ value: JSON.stringify({ worktree: "project" }) });
    });

    expect(
      await screen.findByRole("button", { name: "Where it works: Project folder" }),
    ).toBeInTheDocument();
  });

  it.each(["review", "parallelize", "handoff --model=test --worktree=new"])(
    "does not dispatch /cadencr:%s outside Git",
    (command) => {
      render(
        <WorkspaceGitContext
          value={{ hasGit: false, branch: undefined, error: null, retry: vi.fn() }}
        >
          <Harness text={`/cadencr:${command}`} />
        </WorkspaceGitContext>,
      );
      expect(screen.getByText(/requires a Git repository/)).toHaveAttribute("role", "status");
      expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /Where it works/ })).not.toBeInTheDocument();
    },
  );

  it.each([true, false])(
    "blocks skill dispatch on catalog failure (cached: %s)",
    async (cached) => {
      const refetch = vi.fn();
      mockUseListVirtualSkills.mockReturnValue({
        isError: true,
        error: new Error("Unavailable"),
        refetch,
        data: cached ? SKILLS : undefined,
      });
      const { user } = render(
        <WorkspaceGitContext
          value={{ hasGit: false, branch: undefined, error: null, retry: vi.fn() }}
        >
          <Harness text="cadencr:review" />
        </WorkspaceGitContext>,
      );
      const send = screen.getByRole("button", { name: "send" });
      expect(send).toBeDisabled();
      expect(send).toHaveAttribute("data-busy-now", "true");
      expect(screen.queryByText("Offer parallelize")).not.toBeInTheDocument();
      if (cached) expect(screen.getByText(/requires a Git repository/)).toBeInTheDocument();
      else {
        await user.click(screen.getByRole("button", { name: "Retry" }));
        expect(refetch).toHaveBeenCalledOnce();
      }
    },
  );

  it("waits for the first commit before offering isolated workers", () => {
    render(
      <WorkspaceGitContext value={{ hasGit: true, branch: undefined, error: null, retry: vi.fn() }}>
        <Harness text="$cadencr:parallelize" />
      </WorkspaceGitContext>,
    );
    expect(screen.getByText(/after the first commit/)).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
  });

  it("uses the project folder for handoffs without changing the saved Git preference", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    seedSkillPreference(
      queryClient,
      "virtual_skill_config.handoff",
      JSON.stringify({ worktree: "new" }),
    );
    const { unmount } = render(
      <WorkspaceGitContext
        value={{ hasGit: false, branch: undefined, error: null, retry: vi.fn() }}
      >
        <Harness text="/cadencr:handoff continue" />
      </WorkspaceGitContext>,
      { queryClient },
    );
    expect(screen.queryByRole("button", { name: /Where it works/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByText(/The new session will work in this folder/)).toBeInTheDocument();
    expect(screen.getByTestId("sent")).toHaveTextContent(
      "/cadencr:handoff --worktree=project continue",
    );
    expect(mockSetWorkspaceSetting).not.toHaveBeenCalled();
    unmount();
    render(<Harness text="/cadencr:handoff continue" />, { queryClient });
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
  });

  it("writes the chosen worktree into the sent prompt and persists it for the skill", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const { unmount } = render(<Harness text="/cadencr:review branch" />, { queryClient });
    expect(screen.queryByTitle(/Added after the command/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));
    expect(
      await screen.findByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
    expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.review", {
      value: JSON.stringify({ worktree: "new" }),
      expected_value: null,
    });
    // The wizard previews exactly what the send adds.
    expect(screen.getByTitle("Added after the command: --worktree=new")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent("/cadencr:review --worktree=new branch");

    // A fresh wizard mount (another conversation or reload) restores the choice.
    unmount();
    render(<Harness text="/cadencr:review unstaged" />, { queryClient });
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent("/cadencr:review --worktree=new unstaged");
  });

  it("restores saved agent and worktree preferences independently per virtual skill", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const reviewSaved = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
      thinking: "high",
      permissionMode: "plan",
      worktree: "new",
    });
    const handoffSaved = JSON.stringify({
      target: { providerId: "claude_code", modelId: "sonnet" },
      worktree: "project",
    });
    seedSkillPreference(queryClient, "virtual_skill_config.review", reviewSaved);
    seedSkillPreference(queryClient, "virtual_skill_config.handoff", handoffSaved);

    const { rerender } = render(<Harness text="/cadencr:review branch" />, { queryClient });
    expect(screen.getByText("GPT-5")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
    expect(
      screen.getByTitle(
        "Added after the command: --provider=codex --model=gpt-5 --thinking=high --mode=plan --worktree=new",
      ),
    ).toBeInTheDocument();

    // Switching to another virtual skill loads its own separate stored preference.
    rerender(<Harness text="/cadencr:handoff next step" />);
    expect(screen.getByText("Sonnet")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: Project folder" }),
    ).toBeInTheDocument();
    expect(
      screen.getByTitle(
        "Added after the command: --provider=claude_code --model=sonnet --worktree=project",
      ),
    ).toBeInTheDocument();

    // Editing handoff only writes handoff's preference key and leaves review untouched.
    await user.click(screen.getByRole("button", { name: "Let the agent pick the model" }));
    await waitFor(() =>
      expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.handoff", {
        value: JSON.stringify({ worktree: "project" }),
        expected_value: handoffSaved,
      }),
    );

    rerender(<Harness text="/cadencr:review branch" />);
    expect(screen.getByText("GPT-5")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
  });

  it("drops disappeared providers/models and unauthorized modes from wizard, preview, and send", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    seedSkillPreference(
      queryClient,
      "virtual_skill_config.review",
      JSON.stringify({
        target: { providerId: "claude_code", modelId: "haiku" },
        thinking: "high",
        permissionMode: "bypassPermissions",
        worktree: "new",
      }),
    );
    seedSkillPreference(
      queryClient,
      "virtual_skill_config.handoff",
      JSON.stringify({
        target: { providerId: "uninstalled_provider", modelId: "ghost" },
        worktree: "project",
      }),
    );

    const { rerender } = render(<Harness text="/cadencr:review branch" />, { queryClient });
    // Haiku keeps its model and worktree, but drops unsupported `high` effort and disabled `bypassPermissions`.
    expect(screen.getByText("Haiku")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mode: the agent picks. Choose a mode" }),
    ).toBeInTheDocument();
    expect(
      screen.getByTitle(
        "Added after the command: --provider=claude_code --model=haiku --worktree=new",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent(
      "/cadencr:review --provider=claude_code --model=haiku --worktree=new branch",
    );

    // Uninstalled provider drops all agent flags while preserving the worktree.
    rerender(<Harness text="/cadencr:handoff next" />);
    expect(screen.getByRole("button", { name: /the agent picks/i })).toBeInTheDocument();
    expect(screen.getByTitle("Added after the command: --worktree=project")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent(
      "/cadencr:handoff --worktree=project next",
    );
  });

  it("merges concurrent client updates via compare-and-swap retry without clobbering fields", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const otherClientSaved = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
    });
    const mergedSaved = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
      worktree: "new",
    });
    mockSetWorkspaceSetting
      .mockResolvedValueOnce({ value: otherClientSaved })
      .mockResolvedValueOnce({ value: mergedSaved });

    render(<Harness text="/cadencr:review branch" />, { queryClient });
    await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));

    expect(await screen.findByText("GPT-5")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: New worktree" }),
    ).toBeInTheDocument();
    expect(mockSetWorkspaceSetting).toHaveBeenNthCalledWith(1, "virtual_skill_config.review", {
      value: JSON.stringify({ worktree: "new" }),
      expected_value: null,
    });
    expect(mockSetWorkspaceSetting).toHaveBeenNthCalledWith(2, "virtual_skill_config.review", {
      value: mergedSaved,
      expected_value: otherClientSaved,
    });
  });

  it("persists resetting back to defaults so cleared options stay cleared", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    seedSkillPreference(
      queryClient,
      "virtual_skill_config.review",
      JSON.stringify({
        target: { providerId: "codex", modelId: "gpt-5" },
        worktree: "new",
      }),
    );

    const { unmount } = render(<Harness text="/cadencr:review" />, { queryClient });
    await user.click(screen.getByRole("button", { name: "Let the agent pick the model" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /the agent picks/i })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Where it works: New worktree" }));
    await user.click(await screen.findByRole("menuitem", { name: /Same worktree/ }));
    await waitFor(() =>
      expect(mockSetWorkspaceSetting).toHaveBeenLastCalledWith("virtual_skill_config.review", {
        value: "{}",
        expected_value: JSON.stringify({ worktree: "new" }),
      }),
    );

    unmount();
    render(<Harness text="/cadencr:review" />, { queryClient });
    expect(screen.getByRole("button", { name: /the agent picks/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: Same worktree" }),
    ).toBeInTheDocument();
    expect(screen.queryByTitle(/Added after the command/)).not.toBeInTheDocument();
  });

  it("ignores stale saved worktrees not offered by the skill", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    seedSkillPreference(
      queryClient,
      "virtual_skill_config.parallelize",
      JSON.stringify({
        target: { providerId: "codex", modelId: "gpt-5" },
        worktree: "project",
      }),
    );

    render(<Harness text="/cadencr:parallelize a; b" />, { queryClient });
    expect(
      screen.getByTitle("Added after the command: --provider=codex --model=gpt-5"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByTestId("sent")).toHaveTextContent(
      "/cadencr:parallelize --provider=codex --model=gpt-5 a; b",
    );
  });

  it("surfaces a corrupt preference error from the single-key read and lets even a default selection repair it", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    const request = vi.spyOn(apiClient, "customInstance").mockImplementation(async (config) => {
      if (config.url === "/api/workspace/settings/virtual_skill_config.review") {
        throw new Error("Setting 'virtual_skill_config.review' must be a supported value");
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    });
    try {
      const user = userEvent.setup();
      const queryClient = createTestQueryClient();
      renderWithQueries(
        emptyWorkspaceSettings,
        unsetSettings(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY),
      )(<Harness text="/cadencr:review branch" />, { queryClient });

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("Could not load saved options for /cadencr:review"),
          { id: "virtual_skill_config.review" },
        ),
      );
      expect(
        await screen.findByRole("button", { name: "Where it works: Same worktree" }),
      ).toBeInTheDocument();

      // Clicking the default worktree still repairs the broken file unconditionally.
      await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
      await user.click(await screen.findByRole("menuitem", { name: /Same worktree/ }));
      await waitFor(() =>
        expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.review", {
          value: "{}",
        }),
      );
    } finally {
      request.mockRestore();
      toastError.mockRestore();
    }
  });

  it("drops stale cached options and recovers unconditionally when a warm-cached preference becomes corrupt", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    const request = vi.spyOn(apiClient, "customInstance").mockImplementation(async (config) => {
      if (config.url === "/api/workspace/settings/virtual_skill_config.review") {
        throw new Error("Setting 'virtual_skill_config.review' must be a supported value");
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    });
    try {
      const user = userEvent.setup();
      const queryClient = createTestQueryClient();
      const key = getGetWorkspaceSettingQueryKey("virtual_skill_config.review");
      // Simulate a previously valid cached / localStorage-hydrated value.
      seedSkillPreference(
        queryClient,
        "virtual_skill_config.review",
        JSON.stringify({ worktree: "new" }),
      );
      render(<Harness text="/cadencr:review branch" />, { queryClient });
      expect(
        screen.getByRole("button", { name: "Where it works: New worktree" }),
      ).toBeInTheDocument();

      // External edit corrupts the setting on disk → refetch fails while stale data remains on the query.
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: key });
      });

      await waitFor(() => expect(toastError).toHaveBeenCalled());
      // UI and outgoing send must fall back to defaults rather than showing/sending stale flags.
      expect(
        await screen.findByRole("button", { name: "Where it works: Same worktree" }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "send" }));
      expect(screen.getByTestId("sent")).toHaveTextContent("/cadencr:review branch");

      // Next edit sends an unconditional repair PUT (no expected_value) instead of deadlocking on CAS.
      await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
      await user.click(await screen.findByRole("menuitem", { name: /Project folder/ }));
      expect(
        await screen.findByRole("button", { name: "Where it works: Project folder" }),
      ).toBeInTheDocument();
      expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.review", {
        value: JSON.stringify({ worktree: "project" }),
      });
    } finally {
      request.mockRestore();
      toastError.mockRestore();
    }
  });

  it("preserves saved agent options on worktree edits when the agent catalog fails to load", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const saved = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
      thinking: "high",
      permissionMode: "plan",
      worktree: "new",
    });
    seedSkillPreference(queryClient, "virtual_skill_config.review", saved);
    mockAgentCatalog.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("catalog offline"),
    });

    render(<Harness text="/cadencr:review branch" />, { queryClient });
    expect(screen.getByText("catalog offline")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Where it works: New worktree" }));
    await user.click(await screen.findByRole("menuitem", { name: /Project folder/ }));

    await waitFor(() =>
      expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.review", {
        value: JSON.stringify({
          target: { providerId: "codex", modelId: "gpt-5" },
          thinking: "high",
          permissionMode: "plan",
          worktree: "project",
        }),
        expected_value: saved,
      }),
    );
  });

  it("shows Saving without optimistic UI while a write is in flight, and surfaces errors without touching bulk cache", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    // Single-read keys must only revalidate their own key on failure, not the bulk settings endpoint.
    const request = vi.spyOn(apiClient, "customInstance").mockImplementation(async (config) => {
      if (config.url === "/api/workspace/settings/virtual_skill_config.review") {
        return { value: null };
      }
      throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    });
    try {
      const user = userEvent.setup();
      const deferred = Promise.withResolvers<SettingValueResponse>();
      mockSetWorkspaceSetting.mockReturnValueOnce(deferred.promise);
      render(<Harness text="/cadencr:review branch" />);

      await user.click(screen.getByRole("button", { name: "Where it works: Same worktree" }));
      await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));

      // While PUT is pending, UI stays on the confirmed value and indicates Saving.
      const group = screen.getByRole("group", { name: "Spawned session" });
      expect(group).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("status", { name: "Saving…" })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Where it works: Same worktree" }),
      ).toBeInTheDocument();

      await act(async () => {
        deferred.reject(new Error("disk full"));
        await deferred.promise.catch(() => {});
      });

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(expect.stringContaining("disk full")),
      );
      expect(group).not.toHaveAttribute("aria-busy");
      expect(
        screen.getByRole("button", { name: "Where it works: Same worktree" }),
      ).toBeInTheDocument();
    } finally {
      request.mockRestore();
      toastError.mockRestore();
    }
  });

  it("says who owns the keys and hands them back to the prompt on Esc", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" />);
    expect(screen.getByText("Configure")).toBeInTheDocument();
    expect(focusInSkillWizard()).toBe(false);

    screen.getByRole("button", { name: "Where it works: Same worktree" }).focus();
    expect(await screen.findByText("Shortcuts set the spawned session")).toBeInTheDocument();
    // The session's own composer shortcuts stand down while the wizard has focus.
    expect(focusInSkillWizard()).toBe(true);

    await user.keyboard("{Escape}");
    expect(focusPrompt).toHaveBeenCalledOnce();
  });

  it("hides the machine choice while the mesh holds only this machine", () => {
    mockUseListMeshNodes.mockReturnValue({
      data: [MESH[2]],
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
    render(<Harness text="/cadencr:review" />);
    expect(screen.queryByRole("combobox", { name: /Runs on/ })).not.toBeInTheDocument();
  });

  it("runs on another machine: its peers, the pushed branch and the flag", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    const options = await screen.findAllByRole("option");
    // This machine, then the peers that can take it, an offline one last and disabled.
    expect(options.map((option) => option.textContent)).toEqual([
      "StudioThis machine",
      "Linux box",
      "Zed boxoffline",
    ]);
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    await user.click(options[1]);

    expect(screen.getByRole("combobox", { name: "Runs on: Linux box" })).toBeInTheDocument();
    // The same worktree cannot follow: the pushed branch takes its place.
    expect(
      screen.getByRole("button", { name: "Where it works: Same branch, pushed" }),
    ).toBeInTheDocument();
    // Followed from here like a session here: no degraded-follow warning.
    expect(screen.queryByText(/does not come back from/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(
        "/cadencr:review --machine=node-b branch",
      ),
    );

    await user.click(screen.getByRole("combobox", { name: "Runs on: Linux box" }));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    expect(
      screen.getByRole("button", { name: "Where it works: Same worktree" }),
    ).toBeInTheDocument();
  });

  it("keeps the machine and its worktree for this composer only", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const saved = JSON.stringify({ worktree: "project" });
    seedSkillPreference(queryClient, "virtual_skill_config.review", saved);
    const { unmount } = render(<Harness text="/cadencr:review" />, { queryClient });
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /Linux box/ }));
    await user.click(screen.getByRole("button", { name: "Where it works: Project folder" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));
    expect(
      screen.getByTitle("Added after the command: --machine=node-b --worktree=new"),
    ).toBeInTheDocument();
    expect(mockSetWorkspaceSetting).not.toHaveBeenCalled();

    // The agent picked there is saved, with this machine's own placement.
    await user.click(
      screen.getByRole("button", { name: "Model: the agent picks. Choose a model" }),
    );
    await user.click(await screen.findByRole("option", { name: /^Haiku/ }));
    await waitFor(() =>
      expect(mockSetWorkspaceSetting).toHaveBeenCalledWith("virtual_skill_config.review", {
        value: JSON.stringify({
          target: { providerId: "claude_code", modelId: "haiku" },
          worktree: "project",
        }),
        expected_value: saved,
      }),
    );
    expect(screen.getByRole("combobox", { name: "Runs on: Linux box" })).toBeInTheDocument();

    // Another composer starts from this machine again.
    unmount();
    render(<Harness text="/cadencr:review" />, { queryClient });
    expect(screen.getByRole("combobox", { name: "Runs on: This machine" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Where it works: Project folder" }),
    ).toBeInTheDocument();
  });

  it("warns when the chosen machine goes offline", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /Linux box/ }));
    mockUseListMeshNodes.mockReturnValue({
      data: [MESH[2], meshNode({ id: "node-b", name: "Linux box", online: false })],
      error: null,
      isError: false,
      refetch: vi.fn(),
    });
    // The next render reads the refreshed list (react-query re-renders on its own).
    await user.click(screen.getByRole("button", { name: "Where it works: Same branch, pushed" }));
    await user.click(await screen.findByRole("menuitem", { name: /New worktree/ }));
    expect(
      screen.getByText("Linux box cannot take the session right now (offline)."),
    ).toBeInTheDocument();
  });

  it("ranks the machines like Auto and explains each excluded one", async () => {
    mockPlaceTask.mockResolvedValue(LINUX_FIRST);
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" projectId={3} />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await vi.waitFor(() =>
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
        "AutoLinux box — has the project, less busy",
        "Linux boxhas the project, less busy",
        "StudioThis machinewill clone the project, this machine",
        "Zed boxoffline",
      ]),
    );
    expect(mockPlaceTask).toHaveBeenCalledWith(
      expect.objectContaining({ project_id: 3, provider_id: "claude_code" }),
      expect.anything(),
    );
  });

  it("asks Auto nothing while the draft runs here and the menu stays closed", async () => {
    mockPlaceTask.mockResolvedValue(LINUX_FIRST);
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review" projectId={3} />);
    await screen.findByRole("combobox", { name: "Runs on: This machine" });
    expect(mockPlaceTask).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await vi.waitFor(() => expect(mockPlaceTask).toHaveBeenCalled());
  });

  it("Auto shows its choice before Send and writes the machine it resolves to", async () => {
    mockPlaceTask.mockResolvedValue(LINUX_FIRST);
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" projectId={3} />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /^Auto/ }));
    expect(
      await screen.findByText("Auto: Linux box — has the project, less busy"),
    ).toBeInTheDocument();
    // Where it works follows the machine Auto picks now.
    expect(
      screen.getByRole("button", { name: "Where it works: Same branch, pushed" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "send" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(
        "/cadencr:review --machine=node-b branch",
      ),
    );
    // Resolved this machine: no flag, the worktree stays here.
    mockPlaceTask.mockResolvedValue(STUDIO_FIRST);
    await user.click(screen.getByRole("button", { name: "send" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(/^\/cadencr:review branch$/),
    );
  });
});

describe("VirtualSkillWizard inside a conversation that starts on another machine", () => {
  let unregister: () => void = () => undefined;
  afterEach(() => {
    unregister();
    endLaunchPlan("ws-feature-9");
    useMachineRegistryStore.setState({ selfId: null });
  });

  async function sendWithAuto(placed: typeof LINUX_FIRST): Promise<void> {
    mockPlaceTask.mockResolvedValue(placed);
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" projectId={3} wsSessionId="ws-feature-9" />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /^Auto/ }));
    await user.click(screen.getByRole("button", { name: "send" }));
  }

  beforeEach(() => {
    useMachineRegistryStore.setState({ selfId: "node-a" });
    // The conversation itself runs on the Linux box.
    unregister = registerLaunchPlanner("ws-feature-9", () =>
      Promise.resolve({ kind: "machine", nodeId: "node-b" }),
    );
  });

  it("names this client's machine when Auto picks it: there, no flag means the Linux box", async () => {
    await sendWithAuto(STUDIO_FIRST);
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(
        "/cadencr:review --machine=node-a branch",
      ),
    );
  });

  it("writes no flag when Auto picks the machine that runs the conversation", async () => {
    await sendWithAuto(LINUX_FIRST);
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(/^\/cadencr:review branch$/),
    );
  });
});

describe("VirtualSkillWizard inside a conversation of another machine", () => {
  const REMOTE = "ws-remote-node-b-7";
  beforeEach(() => useMachineRegistryStore.setState({ selfId: "node-a" }));
  afterEach(() => useMachineRegistryStore.setState({ selfId: null }));

  it("names this client's machine: the conversation's machine reads a missing flag as itself", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" wsSessionId={REMOTE} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(
        "/cadencr:review --machine=node-a branch",
      ),
    );
  });

  it("writes no flag for the conversation's own machine", async () => {
    const user = userEvent.setup();
    render(<Harness text="/cadencr:review branch" wsSessionId={REMOTE} />);
    await user.click(screen.getByRole("combobox", { name: "Runs on: This machine" }));
    await user.click(await screen.findByRole("option", { name: /Linux box/ }));
    await user.click(screen.getByRole("button", { name: "send" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(/^\/cadencr:review branch$/),
    );
  });
});

const LINUX_FIRST = {
  chosen: { node_id: "node-b", name: "Linux box" },
  pinned_node_id: null,
  ranked: [
    entry("node-b", "Linux box", { reasons: ["has_project", "less_loaded"] }),
    entry("node-a", "Studio", { is_self: true, reasons: ["will_clone", "requesting_machine"] }),
    entry("node-z", "Zed box", { eligible: false, exclusions: ["offline"] }),
  ],
};

const STUDIO_FIRST = {
  chosen: { node_id: "node-a", name: "Studio" },
  pinned_node_id: null,
  ranked: [entry("node-a", "Studio", { is_self: true, reasons: ["has_project"] })],
};

function entry(node_id: string, name: string, overrides: Partial<PlacementEntry>): PlacementEntry {
  return {
    node_id,
    name,
    is_self: false,
    eligible: true,
    reasons: [],
    exclusions: [],
    detail: null,
    ...overrides,
  };
}
