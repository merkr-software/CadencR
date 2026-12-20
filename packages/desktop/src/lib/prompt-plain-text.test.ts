import { describe, expect, it } from "vitest";
import { promptPlainText } from "./prompt-plain-text";

const PROMPT =
  "/ping read @src/lib/a.ts like [@@qa / Old work](cadencr-conversation:feature/4) please";

describe("promptPlainText", () => {
  it("names each reference", () => {
    expect(promptPlainText(PROMPT)).toBe("/ping read a.ts like Old work please");
  });

  it("shows the project of another project's conversation", () => {
    expect(promptPlainText(PROMPT, { currentProject: "qa" })).toContain("like Old work");
    expect(promptPlainText(PROMPT, { currentProject: "api" })).toContain("like qa / Old work");
  });

  it("clips the reference it opens with", () => {
    const opening = "@src/a-rather-long-file-name.ts is slow";
    expect(promptPlainText(opening, { maxChars: 10 })).toBe("a-rather-l…");
  });

  it("ends before a reference that does not fit", () => {
    expect(promptPlainText(PROMPT, { maxChars: 13 })).toBe("/ping read…");
    expect(promptPlainText(PROMPT, { maxChars: 15 })).toBe("/ping read a.ts…");
    expect(promptPlainText(PROMPT, { maxChars: 8 })).toBe("/ping re…");
    expect(promptPlainText(PROMPT, { maxChars: 32 })).toBe("/ping read a.ts like Old work pl…");
  });
});
