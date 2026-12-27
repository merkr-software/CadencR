import { describe, expect, it } from "vitest";

import { HEAD, pull } from "@/testing/fixtures";
import { groupOf, landable, statusOf } from "./status";

const asked = { is_author: false, review_requested: true };
const other = { is_author: false, review_requested: false };
const mine = { is_author: true, review_requested: false };
const reviewed = (state: "approved" | "changes_requested" | "commented", head_sha = HEAD) => ({
  ...other,
  review: { state, head_sha },
});

describe("where a pull request stands", () => {
  it.each([
    ["asked for a review", { viewer: asked }, "waiting", "lena asked for your review"],
    ["a draft asks for nothing", { viewer: asked, state: "draft" }, "others", "Still a draft"],
    [
      "the author answered my review",
      { viewer: reviewed("changes_requested", "old") },
      "waiting",
      "New commits since your review",
    ],
    [
      "the author did not answer yet",
      { viewer: reviewed("changes_requested") },
      "others",
      "You asked lena for changes",
    ],
    [
      "the author changed what I commented on",
      { viewer: reviewed("commented", "old") },
      "waiting",
      "New commits since your review",
    ],
    // It was approved: what came after is worth a look, but waits for nobody.
    [
      "changed after my approval",
      { viewer: reviewed("approved", "old") },
      "others",
      "New commits since your approval",
    ],
    ["mine, in conflict", { viewer: mine, conflicts: true }, "yours", "Has conflicts to fix"],
    [
      "mine, failing before anything else",
      { viewer: mine, checks: "failing", decision: "changes_requested" },
      "yours",
      "Checks are failing",
    ],
    [
      "mine, with threads",
      { viewer: mine, unresolved_threads: 2, decision: "approved" },
      "yours",
      "2 threads to resolve",
    ],
    ["mine, approved", { viewer: mine, decision: "approved" }, "yours", "Approved, ready to merge"],
    ["mine, alone", { viewer: mine }, "yours", "Nobody was asked to review it"],
  ] as const)("%s", (_name, changes, group, text) => {
    const read = pull(changes);
    expect([groupOf(read), statusOf(read).text]).toEqual([group, text]);
  });

  it("is over once merged or closed, whatever was asked", () => {
    expect(statusOf(pull({ state: "merged", viewer: asked })).text).toMatch(/^Merged /);
    expect(groupOf(pull({ state: "closed", viewer: asked }))).toBe("others");
  });

  it("is the user's to merge once they approved it, or wrote it", () => {
    const viewers = [asked, mine, reviewed("approved"), reviewed("approved", "old")];
    expect(viewers.map((viewer) => landable(pull({ viewer })))).toEqual([false, true, true, false]);
  });
});
