import { describe, expect, it } from "vitest";
import type { ScheduleTarget } from "@/api/generated";
import { applyScheduleWorktree, retargetScheduleWorktree } from "./worktree";

const HERE: ScheduleTarget = { kind: "new_conversation", project_id: 1, worktree_mode: "skip" };

describe("applyScheduleWorktree", () => {
  it("leaves a base equal to this checkout's branch to the project's HEAD here", () => {
    const next = applyScheduleWorktree(HERE, "from_branch_worktree", "main", "main");
    expect(next).toMatchObject({ worktree_mode: "new", base_branch: undefined });
    expect(applyScheduleWorktree(HERE, "from_branch_worktree", "dev", "main").base_branch).toBe(
      "dev",
    );
  });

  // The destination repository may sit on another branch than this checkout:
  // "from main" must still mean main there.
  it.each(["node-b", "auto"])("carries the base the line shows to %s", (node) => {
    const target = { ...HERE, node };
    expect(applyScheduleWorktree(target, "from_branch_worktree", "main", "main")).toMatchObject({
      worktree_mode: "new",
      base_branch: "main",
    });
    expect(applyScheduleWorktree(target, "from_branch_worktree", null, "main").base_branch).toBe(
      "main",
    );
  });

  it("keeps a reused branch and the plain project folder the same on any machine", () => {
    const elsewhere = { ...HERE, node: "node-b" };
    expect(applyScheduleWorktree(elsewhere, "branch_worktree", "main", "main")).toMatchObject({
      worktree_mode: "reuse",
      reuse_branch: "main",
    });
    expect(applyScheduleWorktree(elsewhere, "on_branch", null, "main")).toMatchObject({
      worktree_mode: "skip",
      base_branch: undefined,
      reuse_branch: undefined,
    });
  });
});

describe("retargetScheduleWorktree", () => {
  it("pins the base when the schedule moves to another machine, and lets it go back here", () => {
    const local = applyScheduleWorktree(HERE, "from_branch_worktree", "main", "main");
    const moved = retargetScheduleWorktree({ ...local, node: "node-b" }, "main");
    expect(moved).toMatchObject({ node: "node-b", worktree_mode: "new", base_branch: "main" });
    expect(retargetScheduleWorktree({ ...moved, node: null }, "main").base_branch).toBeUndefined();
  });

  it("leaves other worktree choices alone", () => {
    const reuse: ScheduleTarget = { ...HERE, worktree_mode: "reuse", reuse_branch: "main" };
    expect(retargetScheduleWorktree({ ...reuse, node: "auto" }, "main")).toEqual({
      ...reuse,
      node: "auto",
    });
  });
});
