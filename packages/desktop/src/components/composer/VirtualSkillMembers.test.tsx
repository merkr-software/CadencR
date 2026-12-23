import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentCatalog } from "@/api/agentRuntime";
import type { SetSettingRequest, SettingValueResponse, VirtualSkillPayload } from "@/api/generated";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { act, screen, waitFor, within } from "@/test-utils";
import {
  emptyWorkspaceSettings,
  renderWithQueries,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import { endLaunchPlan, registerLaunchPlanner } from "@/lib/mesh/launch-plan";
import { useVirtualSkillWizard } from "./useVirtualSkillWizard";
import { VirtualSkillWizard } from "./VirtualSkillWizard";

const { mockAgentCatalog, mockFetchCatalog, mockSetWorkspaceSetting } = vi.hoisted(() => ({
  mockAgentCatalog: vi.fn<(extras?: { machine?: string }) => unknown>(),
  mockFetchCatalog: vi.fn(),
  mockSetWorkspaceSetting:
    vi.fn<(key: string, body: SetSettingRequest) => Promise<SettingValueResponse>>(),
}));

const COUNCIL: VirtualSkillPayload = {
  command: "cadencr:council",
  description: "Put a question to several models",
  details: "They answer apart, then criticize each other.",
  argument_hint: "The question",
  parameters: {
    agent: false,
    worktrees: [],
    machine_worktrees: [],
    members: { min: 2, rounds: 2, read_only: true },
  },
};
const RACE: VirtualSkillPayload = {
  ...COUNCIL,
  command: "cadencr:race",
  parameters: {
    ...COUNCIL.parameters,
    worktrees: ["new"],
    members: { min: 2, rounds: 2, read_only: false },
  },
};

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListVirtualSkills: () => ({ data: [COUNCIL, RACE], isLoading: false, isError: false }),
  setWorkspaceSetting: (key: string, body: SetSettingRequest) => mockSetWorkspaceSetting(key, body),
}));
vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: (extras?: { machine?: string }) => mockAgentCatalog(extras),
  agentCatalogQueryOptions: ({ machine }: { machine: string }) => ({
    queryKey: ["catalog", machine],
    queryFn: () => mockFetchCatalog(machine),
  }),
}));

// The chords the wizard answers now. Pressing them needs a focused tab, which
// this harness has none of.
const chords = new Map<string, () => void>();
vi.mock("./useSkillWizardFocus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useSkillWizardFocus")>()),
  useWizardShortcut: (id: string, run: () => void, enabled: boolean) => {
    if (enabled) chords.set(id, run);
  },
}));

const effort = { supports_effort: true, supported_effort_levels: ["low", "medium", "high"] };
const CATALOG = {
  default_provider: "claude_code",
  providers: [
    {
      id: "claude_code",
      label: "Claude Code",
      status: "available",
      origin: "builtin",
      default_model: "opus",
      read_only: "mode",
      models: [
        { id: "opus", label: "Opus", ...effort },
        { id: "haiku", label: "Haiku", supports_effort: false },
      ],
    },
    {
      id: "codex_cli",
      label: "Codex",
      status: "available",
      origin: "builtin",
      default_model: "gpt-6",
      read_only: "sandbox",
      models: [{ id: "gpt-6", label: "GPT-6", ...effort }],
    },
    {
      id: "acp",
      label: "Other agent",
      status: "available",
      origin: "installed_local",
      default_model: "acp-1",
      read_only: "instructions",
      models: [{ id: "acp-1", label: "ACP One", supports_effort: false }],
    },
  ],
} as unknown as AgentCatalog;

const render = renderWithQueries(
  emptyWorkspaceSettings,
  unsetSettings(
    CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY,
    "virtual_skill_config.council",
    "virtual_skill_config.race",
  ),
);
const editorRef = { current: { focus: vi.fn() } as unknown as PromptEditorHandle };

function Harness({
  typed = "",
  skill = "council",
  wsSessionId,
}: {
  typed?: string;
  skill?: "council" | "race";
  wsSessionId?: string;
}): ReactElement {
  const text = `/cadencr:${skill} ${typed}SQLite or Postgres?`;
  const wizard = useVirtualSkillWizard(text, { providerId: "claude_code", wsSessionId });
  const [sent, setSent] = useState("");
  return (
    <>
      <VirtualSkillWizard state={wizard.state} editorRef={editorRef} shortcutsEnabled />
      <button
        type="button"
        disabled={wizard.isBusy}
        onClick={() => void Promise.resolve(wizard.decorate(text)).then(setSent)}
      >
        send
      </button>
      <output data-testid="sent">{sent}</output>
    </>
  );
}

const member = (letter: string): HTMLElement =>
  screen.getByRole("group", { name: `Member ${letter}` });

beforeEach(() => {
  rejectApiRequests();
  chords.clear();
  mockSetWorkspaceSetting.mockReset();
  mockSetWorkspaceSetting.mockImplementation(async (_key, body) => ({ value: body.value }));
  mockAgentCatalog.mockReturnValue({ data: CATALOG, isLoading: false, isError: false });
});

describe("VirtualSkillMembers", () => {
  it("proposes a member per provider, says what holds each to reading and what the run costs", async () => {
    const { user } = render(<Harness />);
    expect(within(member("A")).getByText("Read-only mode")).toBeInTheDocument();
    expect(within(member("B")).getByText("Read-only sandbox")).toBeInTheDocument();
    expect(within(member("C")).getByText("Asked not to write")).toBeInTheDocument();
    expect(screen.getByText("3 agents × 2 rounds = 6 turns")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent(
        "/cadencr:council --member=claude_code,opus,medium --member=codex_cli,gpt-6,medium --member=acp,acp-1 SQLite or Postgres?",
      ),
    );
    expect(mockSetWorkspaceSetting).not.toHaveBeenCalled();
  });

  it("adds as many members as wanted and removes down to the minimum", async () => {
    const { user } = render(<Harness />);
    for (const count of [4, 5, 6]) {
      await user.click(screen.getByRole("button", { name: "Add a member" }));
      await screen.findByText(`${count} agents × 2 rounds = ${count * 2} turns`);
    }
    expect(member("D")).toHaveTextContent("Haiku");
    for (const count of [5, 4]) {
      await user.click(screen.getByRole("button", { name: `Remove member ${"ABCDEF"[count]}` }));
      await screen.findByText(`${count} agents × 2 rounds = ${count * 2} turns`);
    }

    await user.click(screen.getByRole("button", { name: "Remove member B" }));
    await screen.findByText("3 agents × 2 rounds = 6 turns");
    await user.click(screen.getByRole("button", { name: "Remove member B" }));
    await screen.findByText("2 agents × 2 rounds = 4 turns");
    expect(screen.queryByRole("button", { name: /Remove member/ })).not.toBeInTheDocument();
    expect(member("A")).toHaveTextContent("Opus");
    expect(member("B")).toHaveTextContent("Haiku");
    const [key, body] = mockSetWorkspaceSetting.mock.lastCall ?? [];
    expect(key).toBe("virtual_skill_config.council");
    expect(JSON.parse(body?.value ?? "")).toEqual({
      members: [
        { providerId: "claude_code", modelId: "opus", thinking: "medium" },
        { providerId: "claude_code", modelId: "haiku" },
      ],
    });
  });

  it("runs as many rounds as wanted, one at least, and remembers them for the skill", async () => {
    const { user } = render(<Harness />);
    await user.click(screen.getByRole("button", { name: "One round more" }));
    await screen.findByText("3 agents × 3 rounds = 9 turns");
    expect(JSON.parse(mockSetWorkspaceSetting.mock.lastCall?.[1].value ?? "").rounds).toBe(3);
    await user.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("sent")).toHaveTextContent("--rounds=3 SQLite"));
    await user.click(screen.getByRole("button", { name: "One round less" }));
    await screen.findByText("3 agents × 2 rounds = 6 turns");
    await user.click(screen.getByRole("button", { name: "One round less" }));
    await screen.findByText("3 agents × 1 round = 3 turns");
    expect(screen.getByRole("button", { name: "One round less" })).toBeDisabled();
  });

  it("puts a council in this folder and a race in worktrees, where members write", () => {
    const { rerender } = render(<Harness />);
    expect(screen.getByText("This conversation's folder")).toBeInTheDocument();
    rerender(<Harness skill="race" />);
    expect(screen.getByText("A new worktree each")).toBeInTheDocument();
    expect(member("A")).toHaveTextContent("Opus");
    expect(screen.queryByText(/Read-only|Asked not to write/)).not.toBeInTheDocument();
  });

  it("sets the effort of the member that holds focus, from its button or the shortcut", async () => {
    const { user } = render(<Harness />);
    const effortOf = (letter: string): HTMLElement =>
      within(member(letter)).getByRole("button", { name: "Cycle thinking effort" });
    await user.click(effortOf("B"));
    await waitFor(() => expect(effortOf("B")).toHaveTextContent("High"));
    act(() => chords.get("agent-thinking")?.());
    await waitFor(() => expect(effortOf("B")).toHaveTextContent("Low"));
    expect(effortOf("A")).toHaveTextContent("Medium");
  });

  it("shows the members typed in the prompt instead of its own", () => {
    const { rerender } = render(
      <Harness typed="--member=claude_code,haiku --member=codex_cli,gpt-0 " />,
    );
    expect(screen.getByText("Claude Code · Haiku")).toBeInTheDocument();
    expect(screen.getByText("Codex · gpt-0")).toBeInTheDocument();
    expect(screen.getByText("Not available here")).toBeInTheDocument();
    expect(screen.getByText("2 agents × 2 rounds = 4 turns")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a member" })).not.toBeInTheDocument();
    expect(screen.queryByText(/flags/)).not.toBeInTheDocument();
    rerender(<Harness typed="--member=claude_code,haiku --rounds=4 --member=codex_cli,gpt-6 " />);
    expect(screen.getByText("2 agents × 4 rounds = 8 turns")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "One round more" })).not.toBeInTheDocument();
    rerender(<Harness typed="--member=claude_code,haiku " />);
    expect(screen.getByRole("alert")).toHaveTextContent("At least 2 members are needed");
  });

  it("says why nobody can sit", () => {
    mockAgentCatalog.mockReturnValue({
      data: { ...CATALOG, providers: [] },
      isLoading: false,
      isError: false,
    });
    render(<Harness />);
    expect(screen.getByRole("alert")).toHaveTextContent("No agent is available on this machine");
  });
});

describe("VirtualSkillMembers on another machine", () => {
  /** That machine has Codex alone. */
  const LINUX = {
    ...CATALOG,
    providers: CATALOG.providers.filter((provider) => provider.id === "codex_cli"),
  };
  let unregister: () => void = () => undefined;
  afterEach(() => {
    unregister();
    endLaunchPlan("ws-feature-9");
  });
  const startOnLinux = (): void => {
    unregister = registerLaunchPlanner("ws-feature-9", () =>
      Promise.resolve({ kind: "machine", nodeId: "node-b" }),
    );
  };

  it("offers the agents of the machine the conversation lives on", async () => {
    mockAgentCatalog.mockImplementation((extras) => ({
      data: extras?.machine === "node-b" ? LINUX : CATALOG,
      isLoading: false,
      isError: false,
    }));
    const { user } = render(<Harness wsSessionId="ws-remote-node-b-7" />);
    expect(member("A")).toHaveTextContent("GPT");
    expect(member("B")).toHaveTextContent("GPT");
    await user.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("sent")).toHaveTextContent("--member=codex_cli"));
    expect(screen.getByTestId("sent")).not.toHaveTextContent("claude_code");
  });

  it("keeps the members saved for this machine when only the rounds change there", async () => {
    mockAgentCatalog.mockReturnValue({ data: LINUX, isLoading: false, isError: false });
    const { user } = render(<Harness wsSessionId="ws-remote-node-b-7" />);
    await user.click(screen.getByRole("button", { name: "One round more" }));
    await screen.findByText("2 agents × 3 rounds = 6 turns");
    expect(JSON.parse(mockSetWorkspaceSetting.mock.lastCall?.[1].value ?? "")).toEqual({
      rounds: 3,
    });
  });

  it("replaces the members the machine a conversation starts on does not have", async () => {
    startOnLinux();
    mockFetchCatalog.mockResolvedValue(LINUX);
    const { user } = render(<Harness wsSessionId="ws-feature-9" />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("sent")).toHaveTextContent("--member=codex_cli"));
    expect(screen.getByTestId("sent")).not.toHaveTextContent("claude_code");
    expect(mockFetchCatalog).toHaveBeenCalledWith("node-b");
  });

  it("sends the members as picked to a machine that cannot answer yet", async () => {
    startOnLinux();
    mockFetchCatalog.mockRejectedValue(new Error("offline"));
    const { user } = render(<Harness wsSessionId="ws-feature-9" />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() =>
      expect(screen.getByTestId("sent")).toHaveTextContent("--member=claude_code,opus,medium"),
    );
  });
});
