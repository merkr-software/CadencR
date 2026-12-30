import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import { forwardRef, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@/test-utils";
import type { ScheduleTarget } from "@/api/generated";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { SidebarWorkspacesContext, useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { uiI18n } from "@/lib/i18n/ui";
import frFR from "@/lib/i18n/catalogs/fr-FR.json";
import { ScheduleComposer as Composer, type ScheduleComposerProps } from "./ScheduleComposer";
import { useSchedulePlacement } from "./useScheduleDraft";
import { renderWithQueries, unsetSettings } from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  unsetSettings(
    WORKSPACE_MCP_ENABLED_SETTING_KEY,
    PROJECT_MCP_ENABLED_SETTING_KEY,
    "claude_bypass_permissions_enabled",
  ),
);
beforeEach(rejectApiRequests);

const {
  mockAgentCatalog,
  mockNewSessionSelection,
  mockUseGetBranch,
  mockUseGetFeature,
  mockUseListBranches,
  mockUseGetPromptCommands,
} = vi.hoisted(() => ({
  mockAgentCatalog: vi.fn(),
  mockNewSessionSelection: vi.fn(),
  mockUseGetBranch: vi.fn(),
  mockUseGetFeature: vi.fn(),
  mockUseListBranches: vi.fn(),
  mockUseGetPromptCommands: vi.fn(),
}));

// Records what the composer hands the editor while still rendering the real
// one — driving Lexical's own menus is PromptEditor's test, not this one.
type PromptEditorProps = Record<string, unknown>;
let lastEditorProps: PromptEditorProps = {};
vi.mock("@/components/prompt-editor/PromptEditor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/prompt-editor/PromptEditor")>();
  return {
    ...actual,
    PromptEditor: forwardRef<PromptEditorHandle, PromptEditorProps>(
      function RecordingPromptEditor(props, ref) {
        lastEditorProps = props;
        const Actual = actual.PromptEditor as unknown as React.ComponentType<PromptEditorProps>;
        return <Actual ref={ref} {...props} />;
      },
    ),
  };
});

vi.mock("@/hooks/useFavoriteModels", () => ({
  useFavoriteModels: () => ({ favorites: new Set<string>(), toggleFavorite: vi.fn() }),
}));

// The project's own default resolution has its own settings cascade; here we
// only care that the chip shows what it resolves to.
vi.mock("@/hooks/useNewSessionSelection", () => ({
  useNewSessionSelection: (enabled: boolean, profile?: string) =>
    mockNewSessionSelection(enabled, profile),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: (...args: unknown[]) => mockAgentCatalog(...args),
  useClaudeCodeProfiles: () => ({
    data: { active: "default", profiles: [] },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListVirtualSkills: () => ({
    data: [
      { command: "cadencr:review", parameters: { agent: true, worktrees: ["same", "project"] } },
      { command: "cadencr:parallelize", parameters: { agent: true, worktrees: ["new"] } },
    ],
  }),
  useGetProjectSettings: () => ({ data: [] }),
  useGetBranch: (...args: unknown[]) => mockUseGetBranch(...args),
  useGetFeature: (...args: unknown[]) => mockUseGetFeature(...args),
  useListBranches: (...args: unknown[]) => mockUseListBranches(...args),
  useGetPromptCommands: (...args: unknown[]) => mockUseGetPromptCommands(...args),
}));

const CATALOG = {
  default_provider: "claude_code",
  providers: [
    {
      id: "claude_code",
      label: "Claude Code",
      status: "available",
      default_model: "sonnet",
      models: [
        { id: "sonnet", label: "Sonnet", supports_effort: false },
        { id: "haiku", label: "Haiku", supports_effort: false },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      status: "available",
      default_model: "gpt-5",
      models: [{ id: "gpt-5", label: "GPT-5", supports_effort: false }],
    },
  ],
};

function ScheduleComposer(props: Omit<ScheduleComposerProps, "placement">): ReactElement {
  const placement = useSchedulePlacement(true, props.target, props.initialPrompt);
  return <Composer {...props} placement={placement} />;
}

/** Mirrors the dialog: the composer is controlled by the form state. */
function Harness({
  initial,
  projectPath,
}: {
  initial: ScheduleTarget;
  projectPath?: string;
}): ReactElement {
  const [target, setTarget] = useState<ScheduleTarget>(initial);
  return (
    <>
      <ScheduleComposer
        initialPrompt="Review yesterday's diffs"
        onPromptChange={vi.fn()}
        target={target}
        onTargetChange={setTarget}
        projectPath={projectPath}
      />
      <output data-testid="target">{JSON.stringify(target)}</output>
    </>
  );
}

function currentTarget(): ScheduleTarget {
  return JSON.parse(screen.getByTestId("target").textContent ?? "{}") as ScheduleTarget;
}

function WorkspaceForProject({
  children,
  defaultModel = { providerId: "claude_code", modelId: "gateway" },
}: {
  children: ReactNode;
  defaultModel?: { providerId: string; modelId: string };
}): ReactElement {
  const core = useSidebarWorkspaces();
  return (
    <SidebarWorkspacesContext
      value={{
        ...core,
        workspaces: [
          ...core.workspaces,
          {
            id: "studio",
            name: "Studio",
            defaultModel,
            defaultProfile: { providerId: "claude_code", profileId: "studio-account" },
          },
        ],
        projectWorkspaceIds: { 1: "studio" },
      }}
    >
      {children}
    </SidebarWorkspacesContext>
  );
}

describe("ScheduleComposer", () => {
  beforeEach(() => {
    mockAgentCatalog.mockReturnValue({ data: CATALOG });
    mockNewSessionSelection.mockReturnValue({ providerId: "claude_code", modelId: "sonnet" });
    mockUseGetBranch.mockReturnValue({ data: { branch: "main", has_git: true } });
    mockUseGetPromptCommands.mockReturnValue({
      data: {
        commands: [{ name: "finish-job", description: "Wrap up safely", kind: "skill" }],
        prompt_command_policy: {
          slash_command_placement: "prompt_start",
          skill_reference_trigger: "slash",
          user_shell: true,
        },
      },
      isLoading: false,
    });
    mockUseListBranches.mockReturnValue({ data: [], isLoading: false, isError: false });
    mockUseGetFeature.mockReturnValue({
      data: {
        id: 7,
        title: "Ship schedules",
        project_id: 1,
        runtime_provider: "claude_code",
        model_session: "haiku",
        permission_mode: "plan",
      },
      isLoading: false,
      isError: false,
    });
  });

  afterEach(async () => {
    await act(async () => {
      await uiI18n.changeLanguage("en");
    });
    uiI18n.removeResourceBundle("fr", "ui");
  });

  it("keeps the focused editor and its prompt when the locale changes", async () => {
    const caret = vi.fn(() => new DOMRect());
    Range.prototype.getBoundingClientRect = caret;
    try {
      const { user } = render(
        <ScheduleComposer
          initialPrompt="Review the report"
          onPromptChange={vi.fn()}
          target={{ kind: "conversation", project_id: 1, feature_id: 7 }}
          onTargetChange={vi.fn()}
        />,
      );
      const editor = screen.getByRole("textbox", { name: "Message to the agent" });
      await user.click(editor);
      expect(editor).toHaveFocus();

      uiI18n.addResourceBundle("fr", "ui", {
        conversation: { composer: { agentPromptBar: { describeWithSyntax: "Décrivez la tâche" } } },
      });
      await act(async () => {
        await uiI18n.changeLanguage("fr");
      });

      expect(lastEditorProps.placeholder).toBe("Décrivez la tâche");
      expect(
        screen.getByRole("textbox", {
          name: frFR.ui.conversation.composer.promptEditor.messageToTheAgent,
        }),
      ).toBe(editor);
      expect(editor).toHaveFocus();
      expect(editor).toHaveTextContent("Review the report");
    } finally {
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    }
  });

  it("writes the prompt into the real editor rather than a textarea", () => {
    render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    expect(screen.getByText("Review yesterday's diffs")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /prompt/i })).not.toBeInTheDocument();
  });

  it("shows the model a new conversation would start with, and pins the one you pick", async () => {
    const { user } = render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    // The resolved default, not the words "project default".
    expect(screen.getByText("Sonnet")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Sonnet/ }));
    await user.click(await screen.findByRole("option", { name: /Haiku/i }));

    const target = currentTarget();
    expect(target.provider).toBe("claude_code");
    expect(target.model).toBe("haiku");
  });

  it("shows a pinned agent's own default rather than another agent's model", () => {
    render(<Harness initial={{ kind: "new_conversation", project_id: 1, provider: "codex" }} />);

    // "New session" would start on Claude's Sonnet; a run pinned to Codex
    // can't, and starts on Codex's default instead.
    expect(screen.getByText("GPT-5")).toBeInTheDocument();
    expect(screen.queryByText("Sonnet")).not.toBeInTheDocument();
  });

  it.each([
    { profile: undefined, expectedProfile: "studio-account", label: "Studio gateway" },
    { profile: "individual-account", expectedProfile: "individual-account", label: "Sonnet" },
  ])(
    "scopes the schedule model catalog to $expectedProfile",
    ({ profile, expectedProfile, label }) => {
      mockAgentCatalog.mockImplementation((options?: { profile?: string }) => ({
        data: {
          ...CATALOG,
          providers:
            options?.profile === "studio-account"
              ? CATALOG.providers.map((provider) =>
                  provider.id === "claude_code"
                    ? {
                        ...provider,
                        models: [
                          { id: "gateway", label: "Studio gateway", supports_effort: false },
                        ],
                      }
                    : provider,
                )
              : CATALOG.providers,
        },
      }));
      render(
        <WorkspaceForProject>
          <Harness initial={{ kind: "new_conversation", project_id: 1, profile }} />
        </WorkspaceForProject>,
      );

      expect(mockAgentCatalog).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "claude_code",
          profile: expectedProfile,
          enabled: true,
        }),
      );
      expect(screen.getByText(label)).toBeInTheDocument();
      expect(currentTarget().profile).toBe(profile);
    },
  );

  it("uses the configured selection for a legacy profile pin even when the last prompt differs", () => {
    mockNewSessionSelection.mockImplementation((_enabled: boolean, profile?: string) => ({
      providerId: profile ? "codex" : "claude_code",
      modelId: profile ? "gpt-5" : "sonnet",
      isLoading: false,
    }));
    render(
      <WorkspaceForProject defaultModel={{ providerId: "claude_code", modelId: "haiku" }}>
        <Harness
          initial={{ kind: "new_conversation", project_id: 1, profile: "individual-account" }}
        />
      </WorkspaceForProject>,
    );

    expect(mockNewSessionSelection).toHaveBeenCalledWith(true, "individual-account");
    expect(mockAgentCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        profile: "individual-account",
        enabled: true,
      }),
    );
    expect(screen.getByText("GPT-5")).toBeInTheDocument();
    expect(screen.queryByText("Sonnet")).not.toBeInTheDocument();
    expect(screen.queryByText("Haiku")).not.toBeInTheDocument();
  });

  it("leaves a peer schedule free of this machine's workspace defaults", () => {
    render(
      <WorkspaceForProject defaultModel={{ providerId: "codex", modelId: "gpt-5" }}>
        <Harness initial={{ kind: "new_conversation", project_id: 1, node: "peer" }} />
      </WorkspaceForProject>,
    );

    expect(mockAgentCatalog).not.toHaveBeenCalledWith(
      expect.objectContaining({ profile: "studio-account", enabled: true }),
    );
    expect(screen.getByText("Machine default model")).toBeInTheDocument();
    expect(screen.queryByText("Sonnet")).not.toBeInTheDocument();
    expect(screen.queryByText("GPT-5")).not.toBeInTheDocument();
  });

  it("shows the Auto placement provider from the project's workspace without pinning a model", () => {
    render(
      <WorkspaceForProject defaultModel={{ providerId: "codex", modelId: "gpt-5" }}>
        <Harness initial={{ kind: "new_conversation", project_id: 1, node: "auto" }} />
      </WorkspaceForProject>,
    );

    expect(screen.getByRole("button", { name: /Codex · Model at run time/ })).toBeEnabled();
    expect(screen.queryByText("GPT-5")).not.toBeInTheDocument();
    expect(currentTarget()).toEqual({ kind: "new_conversation", project_id: 1, node: "auto" });
  });

  it("falls back to the global provider for Auto when the workspace model is unavailable", () => {
    render(
      <WorkspaceForProject defaultModel={{ providerId: "codex", modelId: "missing" }}>
        <Harness initial={{ kind: "new_conversation", project_id: 1, node: "auto" }} />
      </WorkspaceForProject>,
    );

    expect(screen.getByText("Claude Code · Model at run time")).toBeInTheDocument();
    expect(screen.getByText("That machine's profile")).toBeInTheDocument();
  });

  it("uses the profile-scoped workspace model alias to resolve the Auto command catalog", () => {
    mockNewSessionSelection.mockReturnValue({ providerId: "codex", modelId: "gpt-5" });
    mockAgentCatalog.mockImplementation((options?: { profile?: string }) => ({
      data: {
        ...CATALOG,
        providers:
          options?.profile === "studio-account"
            ? [
                {
                  ...CATALOG.providers[0],
                  models: [{ id: "claude-sonnet-latest", label: "Sonnet", supports_effort: false }],
                },
              ]
            : CATALOG.providers,
      },
    }));
    render(
      <WorkspaceForProject defaultModel={{ providerId: "claude_code", modelId: "sonnet" }}>
        <Harness
          initial={{ kind: "new_conversation", project_id: 1, node: "auto" }}
          projectPath="/studio"
        />
      </WorkspaceForProject>,
    );

    expect(screen.getByText("Claude Code · Model at run time")).toBeInTheDocument();
    expect(mockUseGetPromptCommands).toHaveBeenCalledWith(
      { cwd: "/studio", provider: "claude_code" },
      expect.objectContaining({ query: expect.objectContaining({ enabled: true }) }),
    );
    expect(currentTarget().provider).toBeUndefined();
  });

  it.each(["auto", "peer"])("honors explicit provider and model pins on %s", (node) => {
    render(
      <WorkspaceForProject defaultModel={{ providerId: "codex", modelId: "gpt-5" }}>
        <Harness
          initial={{
            kind: "new_conversation",
            project_id: 1,
            node,
            provider: "claude_code",
            model: "haiku",
          }}
        />
      </WorkspaceForProject>,
    );

    expect(screen.getByText("Haiku")).toBeInTheDocument();
    expect(screen.getByText("That machine's profile")).toBeInTheDocument();
    expect(currentTarget()).toMatchObject({ provider: "claude_code", model: "haiku" });
  });

  it("shows the agent's default when its catalog lacks the new-session model", () => {
    // Say the last prompt ran on a model only another profile's gateway serves:
    // the run falls back to the default, so the chip must not name the other.
    mockNewSessionSelection.mockReturnValue({ providerId: "claude_code", modelId: "gateway-only" });
    render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    expect(screen.getByText("Sonnet")).toBeInTheDocument();
    expect(screen.queryByText(/gateway-only/)).not.toBeInTheDocument();
  });

  it("filters both the suggestions and a typed Git command in a plain folder", () => {
    mockUseGetBranch.mockReturnValue({ data: { branch: null, has_git: false } });
    mockUseGetPromptCommands.mockReturnValue({
      data: {
        commands: [{ name: "cadencr:review" }, { name: "cadencr:parallelize" }, { name: "custom" }],
      },
    });
    render(
      <ScheduleComposer
        initialPrompt="cadencr:review"
        target={{ kind: "conversation", project_id: 1, feature_id: 7 }}
        onTargetChange={vi.fn()}
        onPromptChange={vi.fn()}
      />,
    );
    expect(lastEditorProps.slashCommands).toEqual([expect.objectContaining({ name: "custom" })]);
    expect(screen.getByText(/requires a Git repository/)).toHaveAttribute("role", "status");
  });

  it("keeps scheduled runs in a plain folder without offering a worktree", () => {
    mockUseGetBranch.mockReturnValue({ data: { branch: null, has_git: false } });
    render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    expect(screen.getByText("This folder doesn’t use Git.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Where the agent works/ }),
    ).not.toBeInTheDocument();
    expect(currentTarget().worktree_mode).toBeUndefined();
  });

  it("requires a choice before switching a previously isolated run to a plain folder", async () => {
    mockUseGetBranch.mockReturnValue({ data: { branch: null, has_git: false } });
    const { user } = render(
      <Harness
        initial={{
          kind: "new_conversation",
          project_id: 1,
          worktree_mode: "reuse",
          reuse_branch: "topic",
        }}
      />,
    );
    expect(currentTarget().worktree_mode).toBe("reuse");
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(currentTarget().worktree_mode).toBe("skip");
    expect(currentTarget().reuse_branch).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Use this folder" })).not.toBeInTheDocument();
  });

  it("stores the working copy the run should use", async () => {
    const { user } = render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    await user.click(screen.getByRole("button", { name: /^Where the agent works/ }));
    await user.click(await screen.findByRole("button", { name: /From branch with worktree/ }));

    expect(currentTarget()).toMatchObject({ worktree_mode: "new" });
  });

  // A scheduled run never checks a branch out, so naming one means "run it
  // there" — which for a schedule is a worktree on that branch.
  it("turns a branch pick into a worktree rather than a silent checkout", async () => {
    mockUseListBranches.mockReturnValue({
      data: [
        { name: "main", is_local: true },
        { name: "feature/x", is_local: true },
      ],
      isLoading: false,
      isError: false,
    });
    const { user } = render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    await user.click(screen.getByRole("button", { name: "Base branch: main" }));
    await user.click(await screen.findByText("feature/x"));

    expect(currentTarget()).toMatchObject({
      worktree_mode: "reuse",
      reuse_branch: "feature/x",
    });
  });

  it("lets an existing conversation's schedule pick a model but not an agent", async () => {
    const { user } = render(
      <Harness initial={{ kind: "conversation", project_id: 1, feature_id: 7 }} />,
    );

    // The conversation's own model, and no launch line: the run uses the
    // conversation's worktree whatever the schedule says.
    expect(screen.getByText("Haiku")).toBeInTheDocument();
    expect(screen.queryByText("Runs in")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Haiku/ }));
    // Only the conversation's own agent is offered.
    expect(screen.queryByRole("option", { name: /GPT-5/i })).not.toBeInTheDocument();

    await user.click(await screen.findByRole("option", { name: /Sonnet/i }));
    const target = currentTarget();
    expect(target.model).toBe("sonnet");
    // The provider is the conversation's; the backend drops it either way.
    expect(target.provider).toBeUndefined();
  });

  it("pins the mode picked from the autonomy menu", async () => {
    const { user } = render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    // Unpinned shows what a new conversation on this agent would start in.
    await user.click(screen.getByRole("button", { name: /^Mode: Auto\./ }));
    // Shift+Tab isn't bound in the editor, so the menu doesn't advertise it.
    expect((await screen.findByRole("menu")).querySelector("kbd")).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: /Auto-Accept Edits/ }));

    expect(currentTarget().permission_mode).toBe("acceptEdits");
    expect(screen.getByRole("button", { name: /^Mode: Auto-Accept Edits/ })).toBeInTheDocument();
  });

  // An unpinned schedule inherits the conversation's mode, so the chip has to
  // read it from the conversation rather than assume the provider default.
  it("shows the mode the targeted conversation is already in", () => {
    render(<Harness initial={{ kind: "conversation", project_id: 1, feature_id: 7 }} />);

    expect(screen.getByRole("button", { name: /^Mode: Plan/ })).toBeInTheDocument();
    expect(currentTarget().permission_mode).toBeUndefined();
  });

  // `project_id` is only required for `new_conversation` targets. The
  // conversation's settings used to be looked up inside its project's feature
  // list, so a target without one silently fell back to the project defaults —
  // showing the wrong agent, model and mode for the run it describes.
  it("resolves a conversation's settings when the target carries no project", () => {
    render(<Harness initial={{ kind: "conversation", feature_id: 7 }} />);

    expect(mockUseGetFeature).toHaveBeenCalledWith(7, expect.anything());
    expect(screen.getByText("Haiku")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Mode: Plan/ })).toBeInTheDocument();
  });

  it("waits for the conversation before showing what the run is configured with", () => {
    mockUseGetFeature.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    render(<Harness initial={{ kind: "conversation", project_id: 1, feature_id: 7 }} />);

    expect(screen.getByLabelText("Loading schedule settings")).toBeInTheDocument();
    // Nothing that would be replaced a moment later by the real value.
    expect(screen.queryByText("Sonnet")).not.toBeInTheDocument();
  });

  it("gives the editor the provider's own commands and skills", () => {
    render(<Harness initial={{ kind: "new_conversation", project_id: 1 }} />);

    expect(lastEditorProps.slashCommands).toEqual([
      { name: "finish-job", description: "Wrap up safely", kind: "skill" },
    ]);
    // `!` runs a shell command on a live session's own channel. A scheduled
    // prompt has no such channel, so the trigger stays off however the provider
    // advertises itself.
    expect(lastEditorProps.promptCommandPolicy).toMatchObject({
      skillReferenceTrigger: "slash",
      userShell: false,
    });
  });
});
