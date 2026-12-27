import type { Link, Parent, PhrasingContent, Root, RootContent, Text } from "mdast";
import { visit } from "unist-util-visit";
import {
  readPromptReferences,
  type LabelledPromptReference,
  type PromptRange,
  type PromptReferenceLabelOptions,
  type PromptReferenceOptions,
} from "@/components/prompt-editor/prompt-syntax";
import { promptReferenceHref } from "./prompt-reference-href";

/**
 * Draws a user message as its composer did. References are read from the source,
 * not from the parsed text: Markdown would take the `__` of
 * `@src/__tests__/a.ts` for bold. Line breaks and blank lines stay where they
 * were typed, so the message keeps its shape when it is sent.
 */
export function promptRemarkPlugin(options?: PromptReferenceOptions & PromptReferenceLabelOptions) {
  return (tree: Root, file: { toString(): string }): void => {
    const source = String(file);
    placeReferences(tree, source, readPromptReferences(source, options));
    keepLineBreaks(tree);
    keepBlankLines(tree);
  };
}

/** Where a node sits in the source; `null` for the few that plugins build without a position. */
function sourceRange(node: RootContent): PromptRange | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? null : { start, end };
}

function placeReferences(
  parent: Parent,
  source: string,
  references: readonly LabelledPromptReference[],
): void {
  if (references.length === 0) return;
  for (const child of parent.children) {
    // A link holds no other link: its label keeps the text as written.
    if (!("children" in child) || child.type === "link" || child.type === "linkReference") continue;
    const range = sourceRange(child);
    if (!range) continue;
    placeReferences(
      child,
      source,
      references.filter(({ start, end }) => start >= range.start && end <= range.end),
    );
  }
  // Last first: the offsets of the nodes before a replacement stay true.
  for (const reference of references.toReversed()) replaceWithLink(parent, source, reference);
}

/** Replaces the children `reference` covers, cutting the text around it. */
function replaceWithLink(parent: Parent, source: string, reference: LabelledPromptReference): void {
  const { children } = parent;
  const covers = (offset: number) => (child: RootContent) => {
    const range = sourceRange(child);
    return range !== null && range.start <= offset && offset < range.end;
  };
  const first = children.findIndex(covers(reference.start));
  const last = children.findIndex(covers(reference.end - 1));
  if (first === -1 || last === -1) return;
  // It sits deeper, in a paragraph or an emphasis: placed there already.
  if (first === last && "children" in children[first] && children[first].type !== "link") return;
  const before = textBefore(children[first], source, reference);
  const after = textAfter(children[last], source, reference);
  if (before === null || after === null) return;
  const link: Link = {
    type: "link",
    url: promptReferenceHref(reference.raw, reference.label),
    children: [{ type: "text", value: reference.raw }],
  };
  children.splice(first, last - first + 1, ...before, link, ...after);
}

/** What stays of `node` before the reference; `null` when the reference cannot cut it. */
function textBefore(
  node: RootContent,
  source: string,
  { start, end, raw }: LabelledPromptReference,
) {
  const range = sourceRange(node);
  if (range?.start === start) return [];
  if (node.type !== "text" || !range || !node.position) return null;
  const index =
    end <= range.end
      ? sameOccurrence(node.value, source.slice(range.start, start), raw)
      : indexOfSuffix(node.value, source.slice(start, range.end));
  if (index === null) return null;
  const { position } = node;
  const kept: Text = {
    type: "text",
    value: node.value.slice(0, index),
    position: { start: position.start, end: { ...position.end, offset: start } },
  };
  return kept.value === "" ? [] : [kept];
}

function textAfter(
  node: RootContent,
  source: string,
  { start, end, raw }: LabelledPromptReference,
) {
  const range = sourceRange(node);
  if (range?.end === end) return [];
  if (node.type !== "text" || !range) return null;
  let index: number | null;
  if (start >= range.start) {
    const found = sameOccurrence(node.value, source.slice(range.start, start), raw);
    index = found === null ? null : found + raw.length;
  } else {
    const tail = source.slice(range.start, end);
    index = node.value.startsWith(tail) ? tail.length : null;
  }
  if (index === null) return null;
  const kept: Text = { type: "text", value: node.value.slice(index) };
  return kept.value === "" ? [] : [kept];
}

/**
 * Where `raw` sits in a parsed text, given the source before it. The two differ
 * (line indents, escapes, entities), so occurrences are counted, not offsets.
 */
function sameOccurrence(value: string, sourceBefore: string, raw: string): number | null {
  let index = value.indexOf(raw);
  for (let skip = sourceBefore.split(raw).length - 1; skip > 0 && index !== -1; skip--) {
    index = value.indexOf(raw, index + raw.length);
  }
  return index === -1 ? null : index;
}

function indexOfSuffix(value: string, suffix: string): number | null {
  return value.endsWith(suffix) ? value.length - suffix.length : null;
}

/** Markdown reads a single newline as a space; the composer showed a new line. */
function keepLineBreaks(tree: Root): void {
  visit(tree, "text", (node, index, parent) => {
    if (!parent || index === undefined || !node.value.includes("\n")) return;
    const lines = node.value.split("\n");
    const nodes = lines.flatMap<PhrasingContent>((line, lineIndex) => [
      ...(lineIndex > 0 ? [{ type: "break" } as const] : []),
      ...(line === "" ? [] : [{ type: "text", value: line } as const]),
    ]);
    parent.children.splice(index, 1, ...nodes);
    return index + nodes.length;
  });
}

/** One empty block per blank line between two blocks: `theme.css` gives it a line's height. */
function keepBlankLines(tree: Root): void {
  tree.children = tree.children.flatMap((block, index) => {
    const previousEnd = tree.children[index - 1]?.position?.end.line;
    const start = block.position?.start.line;
    if (previousEnd === undefined || start === undefined || start <= previousEnd) return [block];
    const blankLines = Array.from({ length: start - previousEnd - 1 }, (): RootContent => ({
      type: "paragraph",
      children: [],
      data: { hName: "div" },
    }));
    return [...blankLines, block];
  });
}
