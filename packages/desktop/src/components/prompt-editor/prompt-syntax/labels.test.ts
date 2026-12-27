import { describe, expect, it } from "vitest";
import { conversationLabelParts, promptReferenceLabels, promptReferenceTitle } from "./labels";
import type { PromptReference } from "./types";

const file = (path: string, line?: number): PromptReference => ({
  kind: "file",
  path,
  isDir: path.endsWith("/"),
  ...(line === undefined ? {} : { line }),
});
const conversation = (featureId: number, label: string): PromptReference => ({
  kind: "conversation",
  featureId,
  label,
});
const command = (name: string): PromptReference => ({ kind: "command", name, trigger: "/" });

describe("promptReferenceLabels", () => {
  it("names a file, a folder, a conversation and a command shortly", () => {
    expect(
      promptReferenceLabels([
        file("src/components/PromptEditor.tsx"),
        file("src/composer/"),
        file("src/a.ts", 12),
        conversation(1, "qa / Fix a / b"),
        conversation(2, "Untitled"),
        command("cadencr:review"),
        command("skill-creator:skill-creator"),
      ]),
    ).toEqual([
      "PromptEditor.tsx",
      "composer/",
      "a.ts:12",
      "Fix a / b",
      "Untitled",
      "review",
      "skill-creator:skill-creator",
    ]);
  });

  it("shows the shortest parent that tells two files apart, and only for them", () => {
    expect(
      promptReferenceLabels([
        file("src/a/index.ts"),
        file("src/b/index.ts"),
        file("src/b/index.ts", 4),
        file("index.ts"),
        file("src/main.ts"),
      ]),
    ).toEqual(["a/index.ts", "b/index.ts", "b/index.ts:4", "index.ts", "main.ts"]);
    expect(
      promptReferenceLabels([file("a/x/index.ts"), file("b/x/index.ts"), file("b/y/index.ts")]),
    ).toEqual(["a/x/index.ts", "b/x/index.ts", "y/index.ts"]);
    expect(promptReferenceLabels([file("a/ui/"), file("b/ui/")])).toEqual(["a/ui/", "b/ui/"]);
  });

  it("repeats one label for the same file", () => {
    expect(promptReferenceLabels([file("src/a.ts"), file("src/a.ts")])).toEqual(["a.ts", "a.ts"]);
  });

  it("shows a conversation's project when it is another one, or the titles collide", () => {
    const references = [conversation(1, "qa / Fix"), conversation(2, "web / Ship")];
    expect(promptReferenceLabels(references, { currentProject: "qa" })).toEqual([
      "Fix",
      "web / Ship",
    ]);
    expect(
      promptReferenceLabels([conversation(1, "qa / Fix"), conversation(2, "web / Fix")]),
    ).toEqual(["qa / Fix", "web / Fix"]);
    expect(
      promptReferenceLabels([conversation(1, "qa / Fix"), conversation(1, "qa / Fix")]),
    ).toEqual(["Fix", "Fix"]);
  });
});

describe("conversationLabelParts", () => {
  it("splits at the first separator only, and keeps a label without one", () => {
    expect(conversationLabelParts("qa / a / b")).toEqual({ project: "qa", title: "a / b" });
    expect(conversationLabelParts("a/b")).toEqual({ project: null, title: "a/b" });
    expect(conversationLabelParts(" / b")).toEqual({ project: null, title: " / b" });
  });
});

describe("promptReferenceTitle", () => {
  it("gives what the label leaves out", () => {
    expect(
      promptReferenceTitle({ kind: "file", path: "src/a.ts", isDir: false, line: 3, col: 7 }),
    ).toBe("src/a.ts:3:7");
    expect(promptReferenceTitle(file("src/a.ts"))).toBe("src/a.ts");
    expect(promptReferenceTitle(conversation(1, "qa / Fix"))).toBe("qa / Fix");
    expect(promptReferenceTitle(command("cadencr:review"))).toBe("/cadencr:review");
  });
});
