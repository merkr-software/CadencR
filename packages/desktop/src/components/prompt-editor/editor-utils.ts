import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  type LexicalEditor,
  type UpdateTag,
} from "lexical";
import { $formatPrompt } from "./format-prompt";
import { $createShellCommandPrefixNode } from "./nodes/ShellCommandPrefixNode";
import type { PromptEditorSyntax } from "./prompt-command-syntax";

/** Marks an update whose new text was not typed: its references all become tokens. */
export const INSERTED_TEXT_TAG: UpdateTag = "prompt-inserted-text";

/**
 * Replaces the prompt with `text`, its references as tokens. Places the caret at
 * the end unless `moveSelection` is false.
 */
export function $writeEditorText(
  text: string,
  syntax: PromptEditorSyntax,
  moveSelection = true,
): void {
  const root = $getRoot();
  root.clear();
  // A bare `!` stays text: it is the caret's place until a command is typed.
  const isShell = syntax.shellCommands && text.startsWith("!") && text !== "!";
  for (const [index, line] of (isShell ? text.slice(1) : text).split("\n").entries()) {
    const paragraph = $createParagraphNode();
    if (isShell && index === 0) paragraph.append($createShellCommandPrefixNode());
    if (line.length > 0) paragraph.append($createTextNode(line));
    root.append(paragraph);
  }
  $formatPrompt({ syntax, rebuild: true });

  // `selectEnd()` inside a live `editor.update()` moves the DOM selection into
  // the contenteditable, which focuses it. Callers that populate text without
  // wanting to steal focus (e.g. silent draft restore on phones, where it would
  // pop the on-screen keyboard) pass `moveSelection: false`.
  // A caret left from before would focus it just as well, so it goes too.
  if (moveSelection) root.getLastChild()?.selectEnd();
  else $setSelection(null);
}

export function getEditorText(): string {
  return $getRoot()
    .getChildren()
    .map((line) => line.getTextContent())
    .join("\n");
}

/**
 * Replaces the prompt. `moveSelection: false` does it without focusing the
 * editor; one that already has the focus keeps it, and its caret.
 */
export function setEditorText(
  editor: LexicalEditor,
  text: string,
  syntax: PromptEditorSyntax,
  moveSelection = true,
): void {
  const hasFocus = editor.getRootElement()?.contains(document.activeElement) ?? false;
  editor.update(() => $writeEditorText(text, syntax, moveSelection || hasFocus));
}

/** Inserts text at the caret, or at the end when the editor has no selection. */
export function insertEditorText(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const selection = $getSelection();
      const target = $isRangeSelection(selection) ? selection : $getRoot().selectEnd();
      target.insertRawText(text);
    },
    { tag: INSERTED_TEXT_TAG },
  );
}
