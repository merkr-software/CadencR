import { describe, expect, it } from "vitest";
import type { RuntimeProviderOption } from "@/api/agentRuntime";
import type { VirtualSkillPayload } from "@/api/generated";
import { parseThinkingEffort } from "@/shared/thinking-effort";
import { isValidFlagToken } from "./virtual-skill-catalog";
import {
  AUTO_MACHINE,
  applyVirtualSkillConfig,
  EMPTY_VIRTUAL_SKILL_CONFIG,
  hasVirtualSkillParameters,
  normalizeVirtualSkillConfig,
  parseVirtualSkillConfig,
  reconcileVirtualSkillConfig,
  resolveSkillWorktree,
  serializeVirtualSkillConfig,
  virtualSkillFlags,
  virtualSkillWorktrees,
  withVirtualSkillMachine,
  virtualSkillConfigSettingKey,
} from "./virtual-skill-config";
import { typedSkillFlags, virtualSkillCommandOf } from "./virtual-skill-flags";

function skill(overrides: Partial<VirtualSkillPayload> = {}): VirtualSkillPayload {
  return {
    command: "cadencr:review",
    description: "Review",
    details: "Spawns a reviewer.",
    argument_hint: "unstaged or branch",
    parameters: {
      agent: true,
      worktrees: ["same", "new", "project"],
      machine_worktrees: ["pushed", "new", "project"],
    },
    ...overrides,
  };
}

const LOCAL_ONLY = { machine_worktrees: [] };

describe("virtualSkillCommandOf", () => {
  it("reads the command from either trigger at the prompt start", () => {
    expect(virtualSkillCommandOf("/cadencr:review branch")).toBe("cadencr:review");
    expect(virtualSkillCommandOf("  $cadencr:handoff")).toBe("cadencr:handoff");
  });

  it("ignores anything that is not a leading cadencr command", () => {
    expect(virtualSkillCommandOf("please /cadencr:review")).toBeNull();
    expect(virtualSkillCommandOf("/review")).toBeNull();
    expect(virtualSkillCommandOf("/cadencr:reviewer2")).toBeNull();
  });
});

describe("typedSkillFlags", () => {
  it.each([
    ["cadencr:review --worktree=new --worktree=project", "project"],
    ["$cadencr:review --model=opus[1m] --worktree=same", "same"],
    ["/cadencr:review --worktree=new text --worktree=project", "new"],
    ["/cadencr:review --unknown=flag --worktree=new", undefined],
    ["/cadencr:review --mode=bad! --worktree=new", undefined],
    ["/cadencr:review --worktree=other --worktree=new", undefined],
  ])("matches the leading options of %s", (text, expected) => {
    expect(typedSkillFlags(text, skill()).worktree).toBe(expected);
  });
});

describe("hasVirtualSkillParameters", () => {
  it("skips skills with nothing to configure", () => {
    expect(hasVirtualSkillParameters(skill())).toBe(true);
    expect(
      hasVirtualSkillParameters(
        skill({ parameters: { ...LOCAL_ONLY, agent: false, worktrees: [] } }),
      ),
    ).toBe(false);
    expect(
      hasVirtualSkillParameters(
        skill({ parameters: { ...LOCAL_ONLY, agent: false, worktrees: ["new"] } }),
      ),
    ).toBe(false);
  });
});

describe("applyVirtualSkillConfig", () => {
  it("writes the pinned values as flags after the command", () => {
    expect(
      applyVirtualSkillConfig("/cadencr:review branch", skill(), {
        target: { providerId: "codex", modelId: "gpt-5" },
        thinking: parseThinkingEffort("high"),
        permissionMode: "plan",
        worktree: "new",
      }),
    ).toBe(
      "/cadencr:review --provider=codex --model=gpt-5 --thinking=high --mode=plan --worktree=new branch",
    );
  });

  it("leaves the prompt alone when nothing differs from the defaults", () => {
    expect(applyVirtualSkillConfig("/cadencr:review", skill(), {})).toBe("/cadencr:review");
    expect(applyVirtualSkillConfig("/cadencr:review x", skill(), { worktree: "same" })).toBe(
      "/cadencr:review x",
    );
  });

  it("only pins thinking and mode alongside a pinned model", () => {
    expect(
      applyVirtualSkillConfig("$cadencr:review", skill(), {
        thinking: parseThinkingEffort("high"),
        permissionMode: "plan",
        worktree: "project",
      }),
    ).toBe("$cadencr:review --worktree=project");
  });

  it("never touches a prompt for another skill", () => {
    expect(
      applyVirtualSkillConfig("/cadencr:handoff", skill(), {
        target: { providerId: "codex", modelId: "gpt-5" },
      }),
    ).toBe("/cadencr:handoff");
  });
});

describe("another machine", () => {
  it("offers a choice of machine on its own", () => {
    expect(
      hasVirtualSkillParameters(
        skill({
          parameters: {
            agent: false,
            worktrees: [],
            machine_worktrees: ["new"],
          },
        }),
      ),
    ).toBe(true);
  });

  it("names the machine and measures the placement against the pushed branch", () => {
    const config = withVirtualSkillMachine(skill(), {}, "node-b");
    expect(virtualSkillWorktrees(skill(), config)).toEqual(["pushed", "new", "project"]);
    expect(virtualSkillFlags(skill(), config)).toEqual(["--machine=node-b"]);
    expect(virtualSkillFlags(skill(), { ...config, worktree: "new" })).toEqual([
      "--machine=node-b",
      "--worktree=new",
    ]);
  });

  it("swaps this worktree for the pushed branch and back", () => {
    const there = withVirtualSkillMachine(skill(), { worktree: "same" }, "node-b");
    expect(there.worktree).toBe("pushed");
    const back = withVirtualSkillMachine(skill(), there, undefined);
    expect(back).toEqual({ machine: undefined, worktree: "same" });
    expect(withVirtualSkillMachine(skill(), { worktree: "project" }, "node-b").worktree).toBe(
      "project",
    );
  });

  it("falls back to the default a machine does not offer", () => {
    const parallelize = skill({
      parameters: {
        agent: true,
        worktrees: ["new", "project"],
        machine_worktrees: ["new"],
      },
    });
    expect(withVirtualSkillMachine(parallelize, { worktree: "project" }, "node-b").worktree).toBe(
      undefined,
    );
  });

  it("keeps the machine while reconciling but never stores it", () => {
    const config = { machine: "node-b", worktree: "new" } as const;
    expect(reconcileVirtualSkillConfig(skill(), config)).toEqual(config);
    expect(serializeVirtualSkillConfig(config)).toBe(JSON.stringify({ worktree: "new" }));
  });

  it("reads a worktree typed after a machine", () => {
    const typed = "/cadencr:review --machine=node-b --worktree=pushed branch";
    expect(typedSkillFlags(typed, skill()).worktree).toBe("pushed");
    const local = skill({ parameters: { agent: true, worktrees: ["same", "new"], ...LOCAL_ONLY } });
    expect(typedSkillFlags(typed, local).worktree).toBeUndefined();
  });

  it("never writes a machine for a skill that stays here", () => {
    const orchestrate = skill({ parameters: { agent: true, worktrees: ["new"], ...LOCAL_ONLY } });
    expect(virtualSkillFlags(orchestrate, { machine: "node-b" })).toEqual([]);
  });

  it("keeps Auto as --machine=auto only for a scheduled prompt", () => {
    expect(virtualSkillFlags(skill(), { machine: AUTO_MACHINE })).toEqual([]);
    expect(virtualSkillFlags(skill(), { machine: AUTO_MACHINE }, { scheduled: true })).toEqual([
      "--machine=auto",
    ]);
    expect(
      applyVirtualSkillConfig(
        "/cadencr:review branch",
        skill(),
        { machine: AUTO_MACHINE },
        {
          scheduled: true,
        },
      ),
    ).toBe("/cadencr:review --machine=auto branch");
  });
});

describe("virtualSkillConfigSettingKey", () => {
  it("maps each virtual skill command to its own workspace setting key", () => {
    expect(virtualSkillConfigSettingKey("cadencr:review")).toBe("virtual_skill_config.review");
    expect(virtualSkillConfigSettingKey("cadencr:handoff")).toBe("virtual_skill_config.handoff");
    expect(virtualSkillConfigSettingKey("parallelize")).toBe("virtual_skill_config.parallelize");
  });
});

describe("parseVirtualSkillConfig & serializeVirtualSkillConfig", () => {
  it("treats unset or empty config as empty without error", () => {
    expect(parseVirtualSkillConfig(null)).toEqual({
      config: EMPTY_VIRTUAL_SKILL_CONFIG,
      error: null,
    });
    expect(parseVirtualSkillConfig("{}")).toEqual({
      config: {},
      error: null,
    });
    expect(serializeVirtualSkillConfig(EMPTY_VIRTUAL_SKILL_CONFIG)).toBe("{}");
  });

  it("round-trips agent and worktree parameters cleanly", () => {
    const raw = serializeVirtualSkillConfig({
      target: { providerId: "codex", modelId: "gpt-5" },
      thinking: parseThinkingEffort("high"),
      permissionMode: "plan",
      worktree: "new",
    });
    expect(parseVirtualSkillConfig(raw)).toEqual({
      config: {
        target: { providerId: "codex", modelId: "gpt-5" },
        thinking: parseThinkingEffort("high"),
        permissionMode: "plan",
        worktree: "new",
      },
      error: null,
    });
  });

  it("accepts OpenCode agent permission modes", () => {
    const parsed = parseVirtualSkillConfig(
      JSON.stringify({
        target: { providerId: "opencode", modelId: "openai/gpt-5.4" },
        permissionMode: "opencodeAgent:build",
      }),
    );
    expect(parsed.error).toBeNull();
    expect(parsed.config.permissionMode).toBe("opencodeAgent:build");
  });

  it("reports malformed JSON or unexpected shapes as errors", () => {
    for (const invalid of [
      "not-json",
      "[]",
      JSON.stringify({ extra: 1 }),
      JSON.stringify({ worktree: "invalid" }),
      JSON.stringify({ target: { providerId: "codex" } }),
      JSON.stringify({ target: { providerId: "codex", modelId: "gpt 5" } }),
      JSON.stringify({ target: { providerId: "codex", modelId: "gpt+5" } }),
      JSON.stringify({ target: { providerId: "codex", modelId: "a`b" } }),
      JSON.stringify({ permissionMode: "bogusMode" }),
    ]) {
      const parsed = parseVirtualSkillConfig(invalid);
      expect(parsed.config).toBe(EMPTY_VIRTUAL_SKILL_CONFIG);
      expect(parsed.error).not.toBeNull();
    }
  });

  it("matches the backend flag-token grammar strictly", () => {
    expect(isValidFlagToken("us.anthropic.claude-sonnet-4-6[1m]")).toBe(true);
    expect(isValidFlagToken("anthropic/claude-x@2025")).toBe(true);
    expect(isValidFlagToken("opencodeAgent:build")).toBe(true);
    expect(isValidFlagToken("gpt+5")).toBe(false);
    expect(isValidFlagToken("a`b")).toBe(false);
    expect(isValidFlagToken("gpt 5")).toBe(false);
    expect(isValidFlagToken("")).toBe(false);
  });
});

describe("normalizeVirtualSkillConfig, reconcileVirtualSkillConfig & resolveSkillWorktree", () => {
  const PROVIDERS: RuntimeProviderOption[] = [
    {
      id: "claude_code",
      label: "Claude Code",
      origin: "built_in",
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
  ];

  it("strips options a skill does not support and defaults", () => {
    const parallelize = skill({
      command: "cadencr:parallelize",
      parameters: { agent: true, worktrees: ["new"], ...LOCAL_ONLY },
    });
    expect(
      normalizeVirtualSkillConfig(parallelize, {
        target: { providerId: "codex", modelId: "gpt-5" },
        worktree: "project",
      }),
    ).toEqual({ target: { providerId: "codex", modelId: "gpt-5" } });

    expect(
      normalizeVirtualSkillConfig(skill(), {
        thinking: parseThinkingEffort("high"),
        permissionMode: "plan",
        worktree: "same",
      }),
    ).toBe(EMPTY_VIRTUAL_SKILL_CONFIG);

    // A model id that violates flag grammar is stripped so it cannot break `--worktree=`.
    expect(
      normalizeVirtualSkillConfig(skill(), {
        target: { providerId: "codex", modelId: "gpt+5" },
        worktree: "new",
      }),
    ).toEqual({ worktree: "new" });
  });

  it("drops disappeared providers/models, unsupported efforts, and unauthorized opt-in modes", () => {
    const catalog = {
      providers: PROVIDERS,
      enabledOptInModesFor: () => [],
    };
    // Provider gone → drop agent fields, keep worktree.
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "codex", modelId: "gpt-5" },
          thinking: parseThinkingEffort("high"),
          permissionMode: "plan",
          worktree: "new",
        },
        catalog,
      ),
    ).toEqual({ worktree: "new" });

    // Model gone → drop agent fields, keep worktree.
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "claude_code", modelId: "deleted-model" },
          worktree: "project",
        },
        catalog,
      ),
    ).toEqual({ worktree: "project" });

    // Effort unsupported by haiku + bypassPermissions not opted in → keep model, drop effort & mode.
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "claude_code", modelId: "haiku" },
          thinking: parseThinkingEffort("high"),
          permissionMode: "bypassPermissions",
          worktree: "new",
        },
        catalog,
      ),
    ).toEqual({
      target: { providerId: "claude_code", modelId: "haiku" },
      worktree: "new",
    });

    // When bypassPermissions is enabled and effort is supported, keep all fields.
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "claude_code", modelId: "sonnet" },
          thinking: parseThinkingEffort("high"),
          permissionMode: "bypassPermissions",
          worktree: "new",
        },
        {
          providers: PROVIDERS,
          enabledOptInModesFor: (providerId) =>
            providerId === "claude_code" ? ["bypassPermissions"] : [],
        },
      ),
    ).toEqual({
      target: { providerId: "claude_code", modelId: "sonnet" },
      thinking: parseThinkingEffort("high"),
      permissionMode: "bypassPermissions",
      worktree: "new",
    });

    // Claude alias ("sonnet") resolves against a concrete catalog id and keeps supported effort.
    const aliasProviders: RuntimeProviderOption[] = [
      {
        ...PROVIDERS[0],
        models: [
          {
            id: "us.anthropic.claude-sonnet-4-6",
            label: "Sonnet",
            supports_effort: true,
            supported_effort_levels: ["low", "high"],
          },
        ],
      },
      {
        id: "opencode",
        label: "OpenCode",
        origin: "built_in",
        status: "available",
        default_model: "openai/gpt-5",
        models: [{ id: "openai/gpt-5", label: "GPT-5", supports_effort: false }],
        modes: [
          { id: "opencodeAgent:build", label: "Build", description: "Build" },
          { id: "opencodeAgent:plan", label: "Plan", description: "Plan" },
          { id: "opencodeAgent:code reviewer", label: "Reviewer", description: "Invalid token" },
        ],
      },
      {
        id: "single_mode",
        label: "Single Mode",
        origin: "built_in",
        status: "available",
        default_model: "m1",
        models: [{ id: "m1", label: "M1", supports_effort: false }],
        modes: [{ id: "default", label: "Default", description: "Only mode" }],
      },
    ];
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "claude_code", modelId: "sonnet" },
          thinking: parseThinkingEffort("high"),
        },
        { providers: aliasProviders, enabledOptInModesFor: () => [] },
      ),
    ).toEqual({
      target: { providerId: "claude_code", modelId: "sonnet" },
      thinking: parseThinkingEffort("high"),
    });
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "opencode", modelId: "openai/gpt-5" },
          permissionMode: "opencodeAgent:build",
        },
        { providers: aliasProviders, enabledOptInModesFor: () => [] },
      ),
    ).toEqual({
      target: { providerId: "opencode", modelId: "openai/gpt-5" },
      permissionMode: "opencodeAgent:build",
    });
    // Providers with < 2 visible modes never pin a permissionMode.
    expect(
      reconcileVirtualSkillConfig(
        skill(),
        {
          target: { providerId: "single_mode", modelId: "m1" },
          permissionMode: "default",
        },
        { providers: aliasProviders, enabledOptInModesFor: () => [] },
      ),
    ).toEqual({ target: { providerId: "single_mode", modelId: "m1" } });
  });

  it("falls back to the skill default when a saved worktree is not offered", () => {
    expect(resolveSkillWorktree(["same", "new"], "project")).toBe("same");
    expect(resolveSkillWorktree(["same", "new"], "new")).toBe("new");
    expect(resolveSkillWorktree(["same", "new"], undefined)).toBe("same");
  });
});
