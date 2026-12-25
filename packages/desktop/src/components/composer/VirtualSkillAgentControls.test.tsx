import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen } from "@/test-utils";
import { VirtualSkillAgentControls } from "./VirtualSkillAgentControls";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import {
  renderWithQueries,
  unsetSettings,
  emptyWorkspaceSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  emptyWorkspaceSettings,
  unsetSettings(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY),
);
beforeEach(rejectApiRequests);

// The Claude CLI's own shape: the `haiku` alias (Haiku 5.5) and the pinned
// Haiku 4.5 id share one description, so only the id tells them apart.
const QUICK = "Fastest for quick answers";

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => ({
    data: {
      default_provider: "claude_code",
      providers: [
        {
          id: "claude_code",
          label: "Claude Code",
          status: "available",
          default_model: "sonnet",
          models: [
            { id: "haiku", label: "Haiku 5.5", description: QUICK, supports_effort: false },
            {
              id: "claude-haiku-4-5-20251001",
              label: "Haiku 4.5",
              description: QUICK,
              supports_effort: false,
            },
            {
              id: "sonnet",
              label: "Sonnet",
              supports_effort: true,
              supported_effort_levels: ["low", "high", "bad+effort"],
            },
            { id: "gpt+5", label: "Invalid Plus Model", supports_effort: false },
          ],
        },
        {
          id: "codex",
          label: "Codex",
          status: "available",
          default_model: "gpt-5.5",
          models: [
            { id: "gpt-5.5", label: "GPT-5.5" },
            { id: "gpt-6-luna", label: "GPT-6 Luna" },
          ],
        },
        {
          id: "opencode",
          label: "OpenCode",
          status: "available",
          default_model: "openai/gpt-5",
          models: [{ id: "openai/gpt-5", label: "GPT-5", supports_effort: false }],
          modes: [
            { id: "opencodeAgent:build", label: "Build", description: "Build agent" },
            { id: "opencodeAgent:plan", label: "Plan", description: "Plan agent" },
            {
              id: "opencodeAgent:code reviewer",
              label: "Code Reviewer",
              description: "Invalid flag token",
            },
          ],
        },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

async function pickModel(name: RegExp): Promise<ReturnType<typeof vi.fn>> {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<VirtualSkillAgentControls config={{}} onChange={onChange} shortcutsActive={false} />);
  await user.click(screen.getByRole("button", { name: "Model: the agent picks. Choose a model" }));
  await user.click(screen.getByRole("option", { name }));
  return onChange;
}

describe("VirtualSkillAgentControls", () => {
  it.each([true, false])(
    "names the shortcuts only while the wizard holds the keys (%s)",
    async (shortcutsActive) => {
      const user = userEvent.setup();
      const keysOn = async (name: string | RegExp): Promise<boolean> => {
        await user.hover(screen.getByRole("button", { name }));
        await screen.findByRole("tooltip");
        return document.querySelector('[data-slot="tooltip-content"] kbd') !== null;
      };
      const { rerender } = render(
        <VirtualSkillAgentControls
          config={{}}
          onChange={vi.fn()}
          shortcutsActive={shortcutsActive}
        />,
      );
      expect(await keysOn("Model: the agent picks. Choose a model")).toBe(shortcutsActive);

      rerender(
        <VirtualSkillAgentControls
          config={{ target: { providerId: "claude_code", modelId: "sonnet" } }}
          onChange={vi.fn()}
          shortcutsActive={shortcutsActive}
        />,
      );
      expect(await keysOn("Mode: the agent picks. Choose a mode")).toBe(shortcutsActive);
      expect(await keysOn(/thinking effort/i)).toBe(shortcutsActive);
    },
  );

  it("leaves the mode to the agent until the user picks one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const target = { providerId: "claude_code", modelId: "haiku" };
    const initial = { target };
    render(
      <VirtualSkillAgentControls config={initial} onChange={onChange} shortcutsActive={false} />,
    );

    // A pinned model alone pins no mode: nothing would write `--mode=`.
    const agentPicks = screen.getByRole("button", { name: "Mode: the agent picks. Choose a mode" });
    await user.click(agentPicks);

    expect(onChange).toHaveBeenCalledOnce();
    const next = onChange.mock.calls[0][0](initial);
    expect(next).toEqual(expect.objectContaining({ target, permissionMode: expect.any(String) }));
  });

  it("ignores stale mode and effort updates if the confirmed target already changed", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const claudeTarget = { providerId: "claude_code", modelId: "sonnet" };
    render(
      <VirtualSkillAgentControls
        config={{ target: claudeTarget }}
        onChange={onChange}
        shortcutsActive={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Mode: the agent picks. Choose a mode" }));
    const modeUpdate = onChange.mock.calls[0][0];
    const switchedProvider = { target: { providerId: "codex", modelId: "gpt-5" } };
    expect(modeUpdate(switchedProvider)).toBe(switchedProvider);

    onChange.mockClear();
    await user.click(screen.getByRole("button", { name: /thinking effort/i }));
    const effortUpdate = onChange.mock.calls[0][0];
    const switchedModel = { target: { providerId: "claude_code", modelId: "haiku" } };
    expect(effortUpdate(switchedModel)).toBe(switchedModel);
    expect(effortUpdate({ target: claudeTarget })).toEqual(
      expect.objectContaining({ target: claudeTarget, thinking: expect.any(String) }),
    );
  });

  it.each([
    [/^Haiku 5\.5/, "claude_code", "haiku"],
    [/^Haiku 4\.5/, "claude_code", "claude-haiku-4-5-20251001"],
    [/^GPT-6 Luna/, "codex", "gpt-6-luna"],
  ])("pins the picked entry's own catalog id (%s)", async (name, providerId, modelId) => {
    const onChange = await pickModel(name);

    expect(onChange.mock.calls[0][0]({})).toEqual(
      expect.objectContaining({ target: { providerId, modelId } }),
    );
  });

  it("filters out non-flag-token models, thinking efforts, and OpenCode modes", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <VirtualSkillAgentControls config={{}} onChange={onChange} shortcutsActive={false} />,
    );

    // Picker hides models whose id breaks `--model=<id>` flag parsing.
    await user.click(
      screen.getByRole("button", { name: "Model: the agent picks. Choose a model" }),
    );
    expect(await screen.findByText("Haiku 5.5")).toBeInTheDocument();
    expect(screen.queryByText("Invalid Plus Model")).not.toBeInTheDocument();

    // OpenCode mode cycling includes valid custom agents and skips modes containing spaces.
    const opencodeTarget = { providerId: "opencode", modelId: "openai/gpt-5" };
    rerender(
      <VirtualSkillAgentControls
        config={{ target: opencodeTarget }}
        onChange={onChange}
        shortcutsActive={false}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Mode: the agent picks. Choose a mode" }));
    const cycleUpdate = onChange.mock.calls[0][0];
    expect(cycleUpdate({ target: opencodeTarget, permissionMode: "plan" })).toEqual({
      target: opencodeTarget,
      permissionMode: "opencodeAgent:build",
    });
    expect(cycleUpdate({ target: opencodeTarget, permissionMode: "opencodeAgent:build" })).toEqual({
      target: opencodeTarget,
      permissionMode: "opencodeAgent:plan",
    });
    // Wraps back to agent-picks (undefined) without hitting "opencodeAgent:code reviewer".
    expect(cycleUpdate({ target: opencodeTarget, permissionMode: "opencodeAgent:plan" })).toEqual({
      target: opencodeTarget,
      permissionMode: undefined,
    });
  });
});
