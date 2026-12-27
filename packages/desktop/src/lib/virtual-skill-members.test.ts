import { describe, expect, it } from "vitest";
import type { RuntimeProviderOption } from "@/api/agentRuntime";
import type { ReadOnlyGuarantee, VirtualSkillPayload } from "@/api/generated";
import { parseThinkingEffort } from "@/shared/thinking-effort";
import {
  applyVirtualSkillConfig,
  hasVirtualSkillParameters,
  normalizeVirtualSkillConfig,
  parseVirtualSkillConfig,
  reconcileVirtualSkillConfig,
  serializeVirtualSkillConfig,
} from "./virtual-skill-config";
import { typedSkillFlags } from "./virtual-skill-flags";
import {
  memberLetter,
  reconcileMembers,
  suggestMember,
  type VirtualSkillMember,
} from "./virtual-skill-members";

const HIGH = parseThinkingEffort("high");
const MEDIUM = parseThinkingEffort("medium");
const NEEDS = { min: 2, rounds: 2, read_only: true };
const COUNCIL: VirtualSkillPayload = {
  command: "cadencr:council",
  description: "Ask several models",
  details: "",
  argument_hint: "The question",
  parameters: {
    agent: false,
    worktrees: [],
    machine_worktrees: [],
    members: NEEDS,
  },
};
const RACE: VirtualSkillPayload = {
  ...COUNCIL,
  command: "cadencr:race",
  parameters: {
    ...COUNCIL.parameters,
    worktrees: ["new"],
    members: { ...NEEDS, read_only: false },
  },
};
const REVIEW: VirtualSkillPayload = {
  ...COUNCIL,
  command: "cadencr:review",
  parameters: { agent: true, worktrees: ["same"], machine_worktrees: [] },
};

function provider(
  id: string,
  models: string[],
  readOnly: ReadOnlyGuarantee | null = "mode",
  efforts?: string[],
): RuntimeProviderOption {
  return {
    id,
    label: id,
    status: "available",
    origin: "built_in",
    default_model: models[0] ?? null,
    read_only: readOnly,
    models: models.map((model) => ({
      id: model,
      label: model,
      supports_effort: efforts !== undefined,
      supported_effort_levels: efforts,
    })),
  } as RuntimeProviderOption;
}

const CLAUDE = provider("claude_code", ["opus", "haiku"], "mode", ["low", "medium", "high"]);
const CODEX = provider("codex_cli", ["gpt-6", "gpt-6-luna"], "sandbox", ["low", "high"]);
const OPENCODE = provider("opencode", ["big-pickle"]);
const ACP = provider("acp", ["acp-1"], "instructions");

const ids = (members: VirtualSkillMember[]): string[] =>
  members.map((member) => `${member.providerId}/${member.modelId}`);

describe("reconcileMembers", () => {
  it("suggests one default model per provider, three to start with, enforced read-only first", () => {
    const members = reconcileMembers(undefined, NEEDS, [ACP, CLAUDE, CODEX, OPENCODE]);
    expect(ids(members)).toEqual(["claude_code/opus", "codex_cli/gpt-6", "opencode/big-pickle"]);
    expect(members.map((member) => member.thinking)).toEqual(["medium", "low", undefined]);
  });

  it("uses two models of a lone provider, and repeats its only one", () => {
    expect(ids(reconcileMembers(undefined, NEEDS, [CLAUDE]))).toEqual([
      "claude_code/opus",
      "claude_code/haiku",
    ]);
    expect(ids(reconcileMembers(undefined, NEEDS, [OPENCODE]))).toEqual([
      "opencode/big-pickle",
      "opencode/big-pickle",
    ]);
    expect(reconcileMembers(undefined, NEEDS, [])).toEqual([]);
  });

  it("keeps the saved members still offered and only tops up to the minimum", () => {
    const saved: VirtualSkillMember[] = [
      { providerId: "gone", modelId: "x" },
      { providerId: "codex_cli", modelId: "gpt-6-luna", thinking: HIGH },
      { providerId: "codex_cli", modelId: "retired" },
    ];
    expect(reconcileMembers(saved, NEEDS, [CLAUDE, CODEX, OPENCODE])).toEqual([
      { providerId: "codex_cli", modelId: "gpt-6-luna", thinking: HIGH },
      { providerId: "claude_code", modelId: "opus", thinking: MEDIUM },
    ]);
  });

  it("replaces an effort the model does not have and keeps as many members as were picked", () => {
    const saved = Array.from({ length: 12 }, (): VirtualSkillMember => ({
      providerId: "codex_cli",
      modelId: "gpt-6",
      thinking: parseThinkingEffort("max"),
    }));
    const members = reconcileMembers(saved, NEEDS, [CODEX]);
    expect(members).toHaveLength(12);
    expect(members[0].thinking).toBe("low");
  });
});

describe("a member's first effort", () => {
  it("is the model's own default when it has no medium one", () => {
    const [model] = CODEX.models;
    const codex = { ...CODEX, models: [{ ...model, default_effort_level: "high" }] };
    expect(suggestMember([codex], [])?.thinking).toBe("high");
  });
});

describe("memberLetter", () => {
  it("goes on past Z", () => {
    expect([0, 25, 26, 27, 52].map(memberLetter)).toEqual(["A", "Z", "AA", "AB", "BA"]);
  });
});

describe("suggestMember", () => {
  it("adds the provider with the fewest members, on a model nobody uses", () => {
    const current: VirtualSkillMember[] = [
      { providerId: "claude_code", modelId: "opus" },
      { providerId: "codex_cli", modelId: "gpt-6" },
    ];
    expect(suggestMember([CLAUDE, CODEX], current)?.modelId).toBe("haiku");
    expect(suggestMember([CLAUDE, CODEX, ACP], current)?.providerId).toBe("acp");
  });
});

describe("a skill that takes members", () => {
  const members: VirtualSkillMember[] = [
    { providerId: "claude_code", modelId: "opus[1m]", thinking: HIGH },
    { providerId: "opencode", modelId: "openrouter/qwen:free" },
  ];

  it("has a wizard for them alone", () => {
    expect(hasVirtualSkillParameters(COUNCIL)).toBe(true);
    expect(hasVirtualSkillParameters(RACE)).toBe(true);
  });

  it("writes each one as a flag before the question", () => {
    expect(applyVirtualSkillConfig("/cadencr:council SQLite?", COUNCIL, { members })).toBe(
      "/cadencr:council --member=claude_code,opus[1m],high --member=opencode,openrouter/qwen:free SQLite?",
    );
  });

  it("leaves the wizard's out when some are typed by hand", () => {
    const typed = "/cadencr:council --member=a,b --member=c,d Which?";
    expect(applyVirtualSkillConfig(typed, COUNCIL, { members, rounds: 3 })).toBe(
      "/cadencr:council --rounds=3 --member=a,b --member=c,d Which?",
    );
  });

  it("reads a worktree typed after a member or the rounds, for the skill that offers one", () => {
    const race = "/cadencr:race --member=a,b,high --rounds=3 --worktree=new x";
    expect(typedSkillFlags(race, RACE).worktree).toBe("new");
    expect(
      typedSkillFlags("/cadencr:race --member=a --worktree=new x", RACE).worktree,
    ).toBeUndefined();
    expect(
      typedSkillFlags("/cadencr:race --rounds=0 --worktree=new x", RACE).worktree,
    ).toBeUndefined();
    // A council always sits in the conversation's folder.
    expect(typedSkillFlags("/cadencr:council --worktree=new x", COUNCIL).worktree).toBeUndefined();
  });

  it("stops at a flag the skill refuses, as the service does", () => {
    // The service hands these members to the agent as part of the question.
    const refused = "/cadencr:council --model=x --member=a,b --member=c,d Which?";
    expect(typedSkillFlags(refused, COUNCIL)).toEqual({ members: [] });
    expect(applyVirtualSkillConfig(refused, COUNCIL, { members })).toBe(
      "/cadencr:council --member=claude_code,opus[1m],high --member=opencode,openrouter/qwen:free --model=x --member=a,b --member=c,d Which?",
    );
    expect(
      typedSkillFlags("/cadencr:race --worktree=new --member=a,b --rounds=3 --rounds=4 x", RACE),
    ).toEqual({ worktree: "new", members: [{ providerId: "a", modelId: "b" }], rounds: 4 });
    expect(typedSkillFlags("/cadencr:review --member=a,b --mode=plan x", REVIEW)).toEqual({
      members: [],
    });
  });

  it("writes and stores the rounds only when they are not the skill's default", () => {
    expect(applyVirtualSkillConfig("/cadencr:race Go", RACE, { members, rounds: 5 })).toBe(
      "/cadencr:race --member=claude_code,opus[1m],high --member=opencode,openrouter/qwen:free --rounds=5 Go",
    );
    expect(normalizeVirtualSkillConfig(RACE, { members, rounds: 2 }).rounds).toBeUndefined();
    expect(normalizeVirtualSkillConfig(REVIEW, { rounds: 5 }).rounds).toBeUndefined();
    const stored = serializeVirtualSkillConfig({ members, rounds: 5 });
    expect(parseVirtualSkillConfig(stored).config.rounds).toBe(5);
    expect(parseVirtualSkillConfig('{"rounds":0}').error).not.toBeNull();
  });

  it("stores them, and refuses a stored value a flag could not carry", () => {
    const stored = serializeVirtualSkillConfig({ members });
    expect(parseVirtualSkillConfig(stored)).toEqual({ config: { members }, error: null });
    const broken = '{"members":[{"providerId":"a b","modelId":"x"}]}';
    expect(parseVirtualSkillConfig(broken).error).not.toBeNull();
  });

  it("fills them from the live catalog and no other skill gets any", () => {
    const catalog = { providers: [CLAUDE, CODEX], enabledOptInModesFor: () => [] };
    expect(reconcileVirtualSkillConfig(COUNCIL, {}, catalog).members).toHaveLength(2);
    expect(reconcileVirtualSkillConfig(REVIEW, {}, catalog).members).toBeUndefined();
    expect(normalizeVirtualSkillConfig(REVIEW, { members }).members).toBeUndefined();
  });
});
