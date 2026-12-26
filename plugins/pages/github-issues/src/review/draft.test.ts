import { describe, expect, it } from "vitest";

import { finding } from "@/testing/fixtures";
import { parsePatch } from "@cadencr/tab-kit/diff";
import { cannotSend, EMPTY_DRAFT, moved, submissionOf, without, type DraftComment } from "./draft";
import { followed } from "./usePlacedFindings";

const comment: DraftComment = {
  id: "a",
  path: "a.ts",
  side: "new",
  line: 11,
  startLine: 10,
  body: "Wait for it.",
  text: "const a = 1;\nlisten(a);",
  headSha: "old",
  lost: false,
};
const draft = { headSha: "old", body: "Close.", comments: [comment] };
const file = (patch: string) => ({
  path: "a.ts",
  status: "modified" as const,
  additions: 1,
  deletions: 0,
  patch,
});

describe("a draft on another commit", () => {
  it("follows its lines", () => {
    const patch = "@@ -10,1 +10,4 @@\n+// new\n+const a = 1;\n+listen(a);\n end";
    const [now] = moved(draft, "new", [file(patch)]).comments;
    expect(now).toMatchObject({ line: 12, startLine: 11, headSha: "new", lost: false });
  });

  it.each([
    ["changed", "@@ -10,0 +10,2 @@\n+const a = 2;\n+listen(a);"],
    ["are there twice", `@@ -1,0 +1,5 @@\n${"+const a = 1;\n+listen(a);\n+\n".repeat(2)}`],
  ])("keeps the words when its lines %s", (_name, patch) => {
    const next = moved(draft, "new", [file(patch)]);
    expect(next.comments[0]?.lost).toBe(true);
    const sent = submissionOf(next, "comment", "new");
    expect(sent.comments).toEqual([]);
    expect(sent.head_sha).toBe("new");
    expect(sent.body).toContain("Close.\n\n`a.ts`, lines 10 to 11 at old:");
  });
});

it("sends each comment on its lines", () => {
  expect(submissionOf(draft, "request_changes", "old")).toEqual({
    event: "request_changes",
    head_sha: "old",
    body: "Close.",
    comments: [{ path: "a.ts", side: "new", line: 11, start_line: 10, body: "Wait for it." }],
  });
});

it("says why a review cannot be sent", () => {
  const reader = { isAuthor: false, headSha: "old" };
  const author = { isAuthor: true, headSha: "old" };
  expect(cannotSend(EMPTY_DRAFT, "comment", reader)).toMatch("Write a comment");
  expect(cannotSend(EMPTY_DRAFT, "approve", reader)).toBeNull();
  expect(cannotSend(draft, "approve", author)).toMatch("your own");
  expect(cannotSend(draft, "comment", author)).toBeNull();
  // Its lines are those of another commit: they would land anywhere.
  expect(cannotSend(draft, "comment", { ...reader, headSha: "new" })).toMatch("latest lines");
});

it("keeps what was written while the rest was on its way", () => {
  const late = { ...comment, id: "b", body: "And this?" };
  const now = { ...draft, body: "Close. Also:", comments: [comment, late] };
  expect(without(now, draft)).toEqual({ ...now, comments: [late] });
  expect(without(draft, draft)).toEqual(EMPTY_DRAFT);
});

describe("what an agent found on another commit", () => {
  const hunks = parsePatch("@@ -1,2 +1,4 @@\n+// new\n start();\n+retry(pay);\n end();");

  it("follows its line", () => {
    const placed = followed(finding(), ["start();", "retry(pay);", "end();"], hunks);
    expect(placed).toMatchObject({ line: 3, text: "retry(pay);" });
  });

  it.each([
    ["its line changed", finding(), ["start();", "pay();", "end();"]],
    ["the file ends before it", finding({ line: 9 }), ["start();"]],
    ["the file could not be read", finding(), null],
    ["it is about what was there before", finding({ side: "old" }), ["start();", "retry(pay);"]],
  ])("is on none when %s", (_name, one, before) => {
    expect(followed(one, before, hunks)).toMatchObject({ line: one.line, text: null });
  });
});
