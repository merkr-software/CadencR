import { describe, expect, it } from "vitest";
import { shortReferenceLabel } from "./short-reference-label";
import type { PromptReference } from "./prompt-syntax";

const file: PromptReference = { kind: "file", path: "x", isDir: false };
const command = { kind: "command", name: "x" } as PromptReference;

describe("shortReferenceLabel", () => {
  it("leaves a label that fits alone", () => {
    expect(shortReferenceLabel("prompt-editor/index.ts:12", file)).toBe(
      "prompt-editor/index.ts:12",
    );
  });

  it("keeps the end of a file, where its name and line are", () => {
    const label = shortReferenceLabel("ConversationReferenceBadgesPlugin.tsx:120", file);
    expect(label).toMatch(/^….*BadgesPlugin\.tsx:120$/);
    expect(label.length).toBeLessThanOrEqual(32);
  });

  it("keeps the start of anything else", () => {
    expect(shortReferenceLabel("a-command-with-a-name-that-never-seems-to-end", command)).toBe(
      "a-command-with-a-name-that-ne…",
    );
  });

  it("cuts wide characters sooner, and never in the middle of one", () => {
    const label = shortReferenceLabel("🙂".repeat(30), command);
    expect(label).toBe(`${"🙂".repeat(15)}…`);
  });
});
