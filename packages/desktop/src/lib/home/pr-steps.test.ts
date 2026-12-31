import { describe, expect, it } from "vitest";
import { mergeStatus } from "@/test-fixtures/pr-merge-status";
import { branchPr, checks, prSnapshot, prSummary } from "@/test-fixtures/pr-status-snapshot";
import type { ThreadPr } from "@/lib/thread-prs";
import { isUserStep, leadPr, prSteps } from "./pr-steps";

function entry(overrides: Partial<ThreadPr> = {}): ThreadPr {
  return { branch: "feature/retry", pr: prSummary(), isCurrent: true, ...overrides };
}

const RED = checks({ lint: "passing", tests: "failing" });
const held = mergeStatus({ readiness: "blocked", actions: [] });
const steps = (pr: ThreadPr, merge = held, unpushed = 0) => prSteps(pr, { unpushed, merge });

describe("prSteps", () => {
  it("puts what the user can act on before what only time clears", () => {
    const pr = prSummary({ review_state: "changes_requested", state: "draft" });
    expect(steps(entry({ pr, ci: RED }), mergeStatus({ readiness: "conflicts" }), 2)).toEqual([
      "resolve_conflicts",
      "push",
      "fix_ci",
      "address_review",
      "mark_ready",
      "merge",
    ]);
    expect(
      steps(
        entry({ pr: prSummary({ review_state: "pending" }), ci: checks({ tests: "running" }) }),
      ),
    ).toEqual(["checks", "approval"]);
  });

  it("asks to answer the threads left under an approval, and waits for no reviewer who spoke", () => {
    const approved = prSummary({ review_state: "approved" });
    expect(steps(entry({ pr: approved, unresolved_threads: 1 }))).toEqual(["address_review"]);

    const unsatisfied = mergeStatus({
      readiness: "blocked",
      actions: [],
      approvals: { reviewers: [], approved_count: 0, required: 1, satisfied: false },
    });
    const refused = prSummary({ review_state: "changes_requested" });
    expect(steps(entry({ pr: refused }), unsatisfied)).toEqual(["address_review"]);
    expect(steps(entry(), unsatisfied)).toEqual(["approval"]);
  });

  it("ends on the merge: alone once nothing is left, or as soon as the forge offers one", () => {
    expect(steps(entry(), held)).toEqual(["merge"]);
    expect(prSteps(entry(), { unpushed: 0, merge: undefined })).toEqual(["merge"]);
    expect(steps(entry({ ci: RED }), held)).toEqual(["fix_ci"]);
    expect(
      steps(entry({ ci: RED }), mergeStatus({ readiness: "blocked", actions: ["auto_merge"] })),
    ).toEqual(["fix_ci", "merge"]);
    // Already set to merge by itself: that can be taken back.
    expect(steps(entry({ ci: RED }), mergeStatus({ actions: [], cancellable: true }))).toEqual([
      "fix_ci",
      "merge",
    ]);
  });
});

describe("isUserStep", () => {
  it("tells what to do from what to wait for", () => {
    expect(isUserStep("fix_ci", undefined)).toBe(true);
    expect(isUserStep("checks", undefined)).toBe(false);
    expect(isUserStep("approval", undefined)).toBe(false);
    expect(isUserStep("merge", mergeStatus())).toBe(true);
    expect(isUserStep("merge", held)).toBe(false);
  });
});

describe("leadPr", () => {
  const other = branchPr({ number: 43, source_branch: "feature/refund" }, { ci: RED });

  it("leads with the one that asks for something, else the current branch's", () => {
    expect(leadPr(prSnapshot({ other_prs: [other] }))?.pr.number).toBe(43);
    const quiet = branchPr({ number: 43 });
    expect(leadPr(prSnapshot({ other_prs: [quiet] }))?.pr.number).toBe(42);
  });

  it("never leads with one that is over", () => {
    const merged = prSummary({ state: "merged" });
    expect(leadPr(prSnapshot({ pr: merged }))).toBeUndefined();
    expect(leadPr(prSnapshot({ pr: merged, other_prs: [other] }))?.pr.number).toBe(43);
    expect(leadPr(undefined)).toBeUndefined();
  });
});
