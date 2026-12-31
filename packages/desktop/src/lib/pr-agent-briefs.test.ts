import { describe, expect, it } from "vitest";
import { prSummary } from "@/test-fixtures/pr-status-snapshot";
import type { ThreadPr } from "@/lib/thread-prs";
import { formatFailingChecksForAgent, formatTargetUpdateForAgent } from "./pr-agent-briefs";

const CURRENT: ThreadPr = {
  branch: "feature/retry",
  pr: prSummary(),
  isCurrent: true,
  ci: {
    state: "failing",
    checks: [
      { name: "lint", state: "passing" },
      { name: "unit tests", state: "failing", url: "https://forge.test/ci/1" },
      { name: "e2e", state: "failing" },
    ],
  },
};

describe("formatFailingChecksForAgent", () => {
  it("names the checks that failed, with their logs, and not the others", () => {
    expect(formatFailingChecksForAgent(CURRENT)).toBe(
      [
        "CI is failing on Pull request #42 — Retry failed cards. Please find the cause in the logs and fix it in the code.",
        "",
        "- unit tests: <https://forge.test/ci/1>",
        "- e2e",
      ].join("\n"),
    );
  });

  it("says so when the branch is not the one checked out", () => {
    expect(formatFailingChecksForAgent({ ...CURRENT, isCurrent: false })).toMatch(
      /\n\nIt is on the branch `feature\/retry`, not the one checked out here\.$/,
    );
  });
});

describe("formatTargetUpdateForAgent", () => {
  it("asks for the target's commits, and for the conflicts when there are some", () => {
    expect(formatTargetUpdateForAgent(CURRENT, false)).toBe(
      "Pull request #42 — Retry failed cards is out of date with its target. Please bring `main` into `feature/retry`.",
    );
    expect(formatTargetUpdateForAgent(CURRENT, true)).toContain("has merge conflicts");
  });
});
