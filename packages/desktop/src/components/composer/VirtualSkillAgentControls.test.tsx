import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { screen } from "@/test-utils";
import { VirtualSkillAgentControls } from "./VirtualSkillAgentControls";
import {
  renderWithQueries,
  unsetSettings,
  emptyWorkspaceSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  emptyWorkspaceSettings,
  unsetSettings("claude_bypass_permissions_enabled"),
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
  it("leaves the mode to the agent until the user picks one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const target = { providerId: "claude_code", modelId: "haiku" };
    render(
      <VirtualSkillAgentControls config={{ target }} onChange={onChange} shortcutsActive={false} />,
    );

    // A pinned model alone pins no mode: nothing would write `--mode=`.
    const agentPicks = screen.getByRole("button", { name: "Mode: the agent picks. Choose a mode" });
    await user.click(agentPicks);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ target, permissionMode: expect.any(String) }),
    );
  });

  it.each([
    [/^Haiku 5\.5/, "claude_code", "haiku"],
    [/^Haiku 4\.5/, "claude_code", "claude-haiku-4-5-20251001"],
    [/^GPT-6 Luna/, "codex", "gpt-6-luna"],
  ])("pins the picked entry's own catalog id (%s)", async (name, providerId, modelId) => {
    const onChange = await pickModel(name);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ target: { providerId, modelId } }),
    );
  });
});
