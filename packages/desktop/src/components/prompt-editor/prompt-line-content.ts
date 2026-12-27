import {
  $createTextNode,
  $isLineBreakNode,
  $isTextNode,
  type LexicalNode,
  type PointType,
} from "lexical";
import { $isShellCommandPrefixNode } from "./nodes/ShellCommandPrefixNode";
import type { PromptLineNode } from "./nodes/PromptLineNode";
import { PROMPT_REFERENCE_ATOM } from "./prompt-syntax";

/**
 * A line as a string where each node the caret cannot enter (a reference, the
 * hidden shell `!`) is one character. Offsets in it survive any change of how
 * the line is split into nodes, which is what keeps the caret in place.
 */
export interface LineContent {
  text: string;
  /** The nodes behind those characters, by offset. */
  atoms: ReadonlyMap<number, LexicalNode>;
}

function isAtom(node: LexicalNode): boolean {
  return !$isLineBreakNode(node) && (!$isTextNode(node) || $isShellCommandPrefixNode(node));
}

function sizeOf(node: LexicalNode): number {
  return isAtom(node) ? 1 : node.getTextContentSize();
}

export function $readLine(line: PromptLineNode): LineContent {
  const atoms = new Map<number, LexicalNode>();
  let text = "";
  for (const child of line.getChildren()) {
    if (isAtom(child)) {
      atoms.set(text.length, child);
      text += PROMPT_REFERENCE_ATOM;
    } else {
      text += child.getTextContent();
    }
  }
  return { text, atoms };
}

/** Plain nodes for `content` between two offsets. */
export function $contentNodes({ text, atoms }: LineContent, from = 0, to = text.length) {
  const nodes: LexicalNode[] = [];
  let start = from;
  const pushText = (end: number): void => {
    if (end > start) nodes.push($createTextNode(text.slice(start, end)));
  };
  for (const [offset, atom] of atoms) {
    if (offset < from || offset >= to) continue;
    pushText(offset);
    nodes.push(atom);
    start = offset + 1;
  }
  pushText(to);
  return nodes;
}

/** Where `point` is in the line's content, or `null` when it is in another line. */
export function $offsetOfPoint(line: PromptLineNode, point: PointType): number | null {
  const isInLine = point.type === "element" && point.key === line.getKey();
  let offset = 0;
  for (const [index, child] of line.getChildren().entries()) {
    if (isInLine && index === point.offset) return offset;
    if (child.getKey() === point.key) return offset + Math.min(point.offset, sizeOf(child));
    offset += sizeOf(child);
  }
  return isInLine ? offset : null;
}

/** Moves `point` to `offset` of the line's content. */
export function $placePoint(line: PromptLineNode, offset: number, point: PointType): void {
  let start = 0;
  for (const [index, child] of line.getChildren().entries()) {
    const end = start + sizeOf(child);
    if (!isAtom(child) && offset <= end) {
      point.set(child.getKey(), Math.max(0, offset - start), "text");
      return;
    }
    if (offset <= start) {
      point.set(line.getKey(), index, "element");
      return;
    }
    start = end;
  }
  point.set(line.getKey(), line.getChildrenSize(), "element");
}
