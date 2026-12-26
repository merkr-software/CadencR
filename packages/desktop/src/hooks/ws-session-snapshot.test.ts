import { describe, expect, it } from "vitest";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import { transitionTurn } from "@/stores/ws-turn-lifecycle";
import { selectWorkspaceSessionState } from "./ws-session-snapshot";

function launched(patch: Partial<SessionEntry>): SessionEntry {
  const entry = createSessionEntry();
  return {
    ...entry,
    lifecycle: transitionTurn(entry.lifecycle, { type: "prompt_sent" }),
    ...patch,
  };
}

describe("the worktree status a workspace shows", () => {
  it("is creating from the prompt that asks for a worktree", () => {
    const asked = launched({ launchWorkspace: "worktree" });
    expect(selectWorkspaceSessionState(asked).worktreeStatus).toBe("creating");
    const made = { ...asked, worktreeStatus: "created" as const };
    expect(selectWorkspaceSessionState(made).worktreeStatus).toBe("created");
  });

  it("stays idle without a worktree, or once a refused prompt ended its turn", () => {
    const inFolder = launched({ launchWorkspace: "project" });
    expect(selectWorkspaceSessionState(inFolder).worktreeStatus).toBe("idle");
    const refused = launched({ launchWorkspace: "worktree", lifecycle: { phase: "error" } });
    expect(selectWorkspaceSessionState(refused).worktreeStatus).toBe("idle");
  });
});
