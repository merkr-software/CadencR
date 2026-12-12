import { describe, expect, it } from "vitest";
import type { VirtualSkillPayload } from "@/api/generated";
import { parseThinkingEffort } from "@/shared/thinking-effort";
import {
  AUTO_MACHINE,
  applyVirtualSkillConfig,
  hasVirtualSkillParameters,
  virtualSkillCommandOf,
  virtualSkillFlags,
  virtualSkillWorktrees,
  withVirtualSkillMachine,
} from "./virtual-skill-config";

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
      awaits_reply: true,
    },
    ...overrides,
  };
}

const LOCAL_ONLY = { machine_worktrees: [], awaits_reply: false };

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
            awaits_reply: true,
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
        awaits_reply: true,
      },
    });
    expect(withVirtualSkillMachine(parallelize, { worktree: "project" }, "node-b").worktree).toBe(
      undefined,
    );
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
