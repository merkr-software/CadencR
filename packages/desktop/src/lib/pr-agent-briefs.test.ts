import { describe, expect, it } from "vitest";
import { prSummary } from "@/test-fixtures/pr-status-snapshot";
import type { ThreadPr } from "@/lib/thread-prs";
import { formatTargetUpdateForAgent } from "./pr-agent-briefs";

const CURRENT: ThreadPr = {
  branch: "feature/retry",
  pr: prSummary(),
  isCurrent: true,
};

describe("formatTargetUpdateForAgent", () => {
  it("asks for the target's commits, and for the conflicts when there are some", () => {
    expect(formatTargetUpdateForAgent(CURRENT, false)).toBe(
      "Pull request #42 — Retry failed cards is out of date with its target. Please bring `main` into `feature/retry`.",
    );
    expect(formatTargetUpdateForAgent(CURRENT, true)).toContain("has merge conflicts");
  });

  it("says so when the branch is not the one checked out", () => {
    expect(formatTargetUpdateForAgent({ ...CURRENT, isCurrent: false }, false)).toMatch(
      /\n\nIt is on the branch `feature\/retry`, not the one checked out here\.$/,
    );
  });
});
