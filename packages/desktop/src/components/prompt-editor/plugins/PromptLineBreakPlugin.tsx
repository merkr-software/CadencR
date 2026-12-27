import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_LOW,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  mergeRegister,
} from "lexical";
import { $isPromptLineNode, type PromptLineNode } from "../nodes/PromptLineNode";
import { $offsetOfPoint, $readLine } from "../prompt-line-content";
import { readListMarker } from "../prompt-syntax";

/** The marker of the item after `text`, or `null` when `text` is no list item. */
export function nextItemPrefix(text: string): string | null {
  const item = readListMarker(text);
  if (!item) return null;
  const marker = item.bullet ?? `${Number(item.number) + 1}${item.delimiter}`;
  return `${item.indent}${marker}${item.space}${item.box && "[ ] "}`;
}

function $listItemAt(line: PromptLineNode, offset: number) {
  const { line: block } = line.getLineFormat();
  if (block.kind !== "list" || offset < block.prefixLength) return null;
  const { text } = $readLine(line);
  return { isEmpty: text.length === block.prefixLength, nextPrefix: nextItemPrefix(text) };
}

/** A new line is a new paragraph. In a list it continues the list, or ends it. */
function $insertLine(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  if (!selection.isCollapsed()) selection.removeText();
  const line = selection.anchor.getNode().getTopLevelElement();
  const offset = $isPromptLineNode(line) ? $offsetOfPoint(line, selection.anchor) : null;
  const item = $isPromptLineNode(line) && offset !== null ? $listItemAt(line, offset) : null;
  if ($isPromptLineNode(line) && item?.isEmpty) {
    line.clear();
    line.selectEnd();
    return true;
  }
  selection.insertParagraph();
  if (item?.nextPrefix) {
    selection.insertText(item.nextPrefix);
    const next = selection.anchor.getNode().getTopLevelElement();
    if ($isPromptLineNode(next)) next.setWrittenMarker(item.nextPrefix);
  }
  return true;
}

export function PromptLineBreakPlugin(): null {
  const [editor] = useLexicalComposerContext();
  useEffect(
    () =>
      mergeRegister(
        editor.registerCommand(INSERT_LINE_BREAK_COMMAND, $insertLine, COMMAND_PRIORITY_LOW),
        editor.registerCommand(INSERT_PARAGRAPH_COMMAND, $insertLine, COMMAND_PRIORITY_LOW),
      ),
    [editor],
  );
  return null;
}
