import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@/test-utils";
import type { ScheduleTarget } from "@/api/generated";
import { PROVIDER_IDS } from "@/lib/providers";
import { ScheduleProfileChip } from "./ScheduleProfileChip";
import type { ScheduleRuntime } from "./useScheduleRuntime";

const { mockUseClaudeCodeProfiles } = vi.hoisted(() => ({
  mockUseClaudeCodeProfiles: vi.fn(),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useClaudeCodeProfiles: (...args: unknown[]) => mockUseClaudeCodeProfiles(...args),
}));

const TARGET: ScheduleTarget = { kind: "new_conversation", project_id: 1, worktree_mode: "skip" };

function runtime(
  providerId: string | undefined,
  newSessionProviderId = providerId,
): ScheduleRuntime {
  return {
    providerId,
    newSessionProviderId,
    profile: undefined,
    isResolving: false,
  } as unknown as ScheduleRuntime;
}

function profilesResult(names: string[], overrides: Record<string, unknown> = {}) {
  return {
    data: { profiles: names.map((name) => ({ name, env: {} })), active: names[0] },
    isLoading: false,
    isError: false,
    ...overrides,
  };
}

function renderChip(providerId: string | undefined = PROVIDER_IDS.CLAUDE_CODE) {
  return render(
    <ScheduleProfileChip target={TARGET} onChange={vi.fn()} runtime={runtime(providerId)} />,
  );
}

describe("ScheduleProfileChip", () => {
  beforeEach(() => {
    mockUseClaudeCodeProfiles.mockReset();
    mockUseClaudeCodeProfiles.mockReturnValue(profilesResult(["work", "personal"]));
  });

  it("offers the profiles once they resolve", () => {
    renderChip();
    expect(screen.getByRole("combobox", { name: "Profile" })).toBeInTheDocument();
  });

  it.each([
    { globalProvider: PROVIDER_IDS.CODEX_CLI, provider: PROVIDER_IDS.CLAUDE_CODE },
    { globalProvider: PROVIDER_IDS.CLAUDE_CODE, provider: undefined },
  ])(
    "binds a profile to its provider when the global provider differs",
    async ({ globalProvider, provider }) => {
      const onChange = vi.fn();
      const { user } = render(
        <ScheduleProfileChip
          target={TARGET}
          onChange={onChange}
          runtime={runtime(PROVIDER_IDS.CLAUDE_CODE, globalProvider)}
        />,
      );

      await user.click(screen.getByRole("combobox", { name: "Profile" }));
      await user.click(await screen.findByRole("option", { name: "personal" }));

      expect(onChange).toHaveBeenCalledWith({ ...TARGET, provider, profile: "personal" });
    },
  );

  it("renders nothing for a provider that has no profile axis", () => {
    renderChip(PROVIDER_IDS.CODEX_CLI);
    expect(screen.queryByRole("combobox", { name: "Profile" })).not.toBeInTheDocument();
  });

  it("stays hidden once resolved with only the default profile", () => {
    mockUseClaudeCodeProfiles.mockReturnValue(profilesResult([]));
    renderChip();
    expect(screen.queryByRole("combobox", { name: "Profile" })).not.toBeInTheDocument();
    expect(screen.queryByText("Loading profiles…")).not.toBeInTheDocument();
  });

  // The emptiness check used to run against the in-flight cache too, so the
  // chip was absent until the fetch settled and then popped into the row.
  it("shows a pending state while the profiles load", () => {
    mockUseClaudeCodeProfiles.mockReturnValue(profilesResult([], { isLoading: true }));
    renderChip();
    expect(screen.getByText("Loading profiles…")).toBeInTheDocument();
  });

  // Same swallow, worse outcome: a failed fetch looked exactly like a provider
  // that simply has no profiles.
  it("surfaces a failed profile load", () => {
    mockUseClaudeCodeProfiles.mockReturnValue(profilesResult([], { isError: true }));
    renderChip();
    expect(screen.getByText("Failed to load profiles")).toBeInTheDocument();
  });

  // Picking a peer clears the profile, but the chip used to let the user pick
  // one again, which the service then refused (`SCHEDULE_NODE_PROFILE`).
  it.each(["node-b", "auto"])("offers no profile for runs on %s, and says why", (node) => {
    render(
      <ScheduleProfileChip
        target={{ ...TARGET, node }}
        onChange={vi.fn()}
        runtime={runtime(PROVIDER_IDS.CLAUDE_CODE)}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "Profile" })).not.toBeInTheDocument();
    expect(screen.getByText("That machine's profile")).toHaveAttribute(
      "title",
      expect.stringMatching(/A profile is one of this machine's/),
    );
  });
});
