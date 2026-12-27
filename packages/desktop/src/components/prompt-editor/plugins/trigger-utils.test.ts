// @vitest-environment happy-dom
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isTextNode,
  createEditor,
  type LexicalNode,
} from "lexical";
import { describe, it, expect } from "vitest";
import { $createReferenceNode } from "../nodes/create-reference-node";
import { MentionNode } from "../nodes/MentionNode";
import { getTriggerMatch } from "./trigger-utils";

/** The match with the caret at `offset` (default: the end) of the last of `$nodes`. */
function matchIn($nodes: () => LexicalNode[], trigger: string, offset?: number) {
  const editor = createEditor({
    nodes: [MentionNode],
    onError: (error) => {
      throw error;
    },
  });
  let match: ReturnType<typeof getTriggerMatch> = null;
  editor.update(
    () => {
      const nodes = $nodes();
      $getRoot().append($createParagraphNode().append(...nodes));
      const last = nodes[nodes.length - 1];
      if ($isTextNode(last))
        match = getTriggerMatch(last, offset ?? last.getTextContentSize(), trigger);
    },
    { discrete: true },
  );
  return match;
}

const matchText = (text: string, trigger: string, offset?: number) =>
  matchIn(() => [$createTextNode(text)], trigger, offset);

describe("getTriggerMatch", () => {
  it.each([
    ["@foo", "@", { query: "foo", triggerOffset: 0 }],
    ["hello @bar", "@", { query: "bar", triggerOffset: 6 }],
    ["/commit", "/", { query: "commit", triggerOffset: 0 }],
    ["@", "@", { query: "", triggerOffset: 0 }],
    ["compare @@auth", "@@", { query: "auth", triggerOffset: 8 }],
    ["@@", "@@", { query: "", triggerOffset: 0 }],
    ["@@Fix flaky te", "@@", { query: "Fix flaky te", triggerOffset: 0 }],
    ["@@Fix ", "@@", { query: "Fix ", triggerOffset: 0 }],
  ])("finds %j for %s", (text, trigger, expected) => {
    expect(matchText(text, trigger)).toEqual(expected);
  });

  it.each([
    ["a trigger inside a word", "test@bar", "@"],
    ["no trigger", "hello world", "@"],
    ["@ past a space", "@foo bar", "@"],
    ["/ past a space", "/review this", "/"],
    ["@@ read as @", "@@foo", "@"],
    ["@@ followed by a space", "@@ foo", "@@"],
    ["@@ past a line", "@@foo\nbar", "@@"],
    ["@@ past the next mention", "@@Fix @foo", "@@"],
    ["@@ past the next command", "@@Fix /rev", "@@"],
  ])("ignores %s", (_name, text, trigger) => {
    expect(matchText(text, trigger)).toBeNull();
  });

  it("only considers text up to the caret", () => {
    expect(matchText("@foo @bar", "@", 4)).toEqual({ query: "foo", triggerOffset: 0 });
  });

  it("needs a space between an inserted reference and the next query", () => {
    const $afterMention = (text: string) => () => [
      $createReferenceNode({
        reference: { kind: "file", path: "src/Footer.tsx", isDir: false },
        raw: "@src/Footer.tsx",
      }),
      $createTextNode(text),
    ];
    expect(matchIn($afterMention("@foo"), "@")).toBeNull();
    expect(matchIn($afterMention("/rev"), "/")).toBeNull();
    expect(matchIn($afterMention(" @foo"), "@")).toEqual({ query: "foo", triggerOffset: 1 });
  });

  it("reads the sibling before: styling may split a line anywhere", () => {
    const $after = (before: string) => () => [
      $createTextNode(before).toggleFormat("bold"),
      $createTextNode("@foo"),
    ];
    expect(matchIn($after("mail"), "@")).toBeNull();
    expect(matchIn($after("see "), "@")).toEqual({ query: "foo", triggerOffset: 0 });
  });
});
