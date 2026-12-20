import { useEffect, useLayoutEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getNodeByKey,
  $getRoot,
  $hasUpdateTag,
  COMMAND_PRIORITY_LOW,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DROP_COMMAND,
  HISTORY_MERGE_TAG,
  PASTE_TAG,
  RootNode,
  SKIP_DOM_SELECTION_TAG,
  TextNode,
  mergeRegister,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import { INSERTED_TEXT_TAG } from "../editor-utils";
import { $formatFrom, $formatPrompt, $isShellPrompt, type FormatOptions } from "../format-prompt";
import { MarkdownTextNode } from "../nodes/MarkdownTextNode";
import { $isPromptLineNode, PromptLineNode } from "../nodes/PromptLineNode";
import type { PromptEditorSyntax } from "../prompt-command-syntax";

/**
 * Draws the draft as it is typed: markdown styles and reference tokens. It runs
 * as node transforms, so a change of look belongs to the keystroke that made it:
 * same render, same undo step. Only the lines an update touched are read.
 */
export function PromptFormatPlugin({ syntax }: { syntax: PromptEditorSyntax }): null {
  const [editor] = useLexicalComposerContext();
  const syntaxRef = useRef(syntax);
  /** Lines to format once the input method is done with the draft. */
  const composedLinesRef = useRef(new Set<NodeKey>());
  useLayoutEffect(
    () => registerFormatting(editor, () => syntaxRef.current, composedLinesRef.current),
    [editor],
  );
  useEffect(() => {
    if (syntaxRef.current === syntax) return;
    syntaxRef.current = syntax;
    formatAgain(editor, syntax, composedLinesRef.current);
  }, [editor, syntax]);
  return null;
}

/** The commands arrived after the draft did: what names one becomes a token. */
function formatAgain(
  editor: LexicalEditor,
  syntax: PromptEditorSyntax,
  composedLines: Set<NodeKey>,
): void {
  if (editor.isComposing()) {
    const keys = editor.read(() => $getRoot().getChildrenKeys());
    for (const key of keys) composedLines.add(key);
    return;
  }
  const isFocused = editor.getRootElement()?.contains(document.activeElement) ?? false;
  editor.update(() => $formatPrompt({ syntax, rebuild: !isFocused }), {
    tag: isFocused ? HISTORY_MERGE_TAG : [HISTORY_MERGE_TAG, SKIP_DOM_SELECTION_TAG],
  });
}

function registerFormatting(
  editor: LexicalEditor,
  getSyntax: () => PromptEditorSyntax,
  composedLines: Set<NodeKey>,
): () => void {
  let wasShell = editor.getEditorState().read(() => $isShellPrompt(getSyntax()));

  /** Lexical tags a paste, not a drop, which it inserts right after these commands. */
  let isDropping = false;
  const $noteDrop = (): boolean => {
    isDropping = true;
    queueMicrotask(() => {
      isDropping = false;
    });
    return false;
  };

  const options = (): FormatOptions => ({
    syntax: getSyntax(),
    rebuild: isDropping || $hasUpdateTag(PASTE_TAG) || $hasUpdateTag(INSERTED_TEXT_TAG),
  });
  /**
   * Lines to format once all of an update's changes are known. Marking them dirty
   * would do as well, but then the undo history takes each typed character for a
   * change of two nodes, and makes it a step of its own.
   */
  const touchedLines = new Set<NodeKey>();
  const $noteLineOf = (node: LexicalNode): void => {
    const line = node.getTopLevelElement();
    if ($isPromptLineNode(line)) touchedLines.add(line.getKey());
  };
  const $formatTouched = (): void => {
    const keys = [...touchedLines];
    touchedLines.clear();
    for (const key of keys) {
      if (editor.isComposing()) {
        composedLines.add(key);
        continue;
      }
      composedLines.delete(key);
      const line = $getNodeByKey(key);
      if ($isPromptLineNode(line)) $formatFrom(line, options());
    }
  };

  return mergeRegister(
    editor.registerNodeTransform(TextNode, $noteLineOf),
    editor.registerNodeTransform(MarkdownTextNode, $noteLineOf),
    editor.registerNodeTransform(PromptLineNode, $noteLineOf),
    // Lexical runs the root's transforms last, whatever changed below it.
    editor.registerNodeTransform(RootNode, () => {
      $formatTouched();
      // A leading `!` typed or removed changes how every other line is drawn.
      if (editor.isComposing() || $isShellPrompt(getSyntax()) === wasShell) return;
      $formatPrompt(options());
    }),
    editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves }) => {
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0 && composedLines.size === 0) return;
      wasShell = editorState.read(() => $isShellPrompt(getSyntax()));
      if (composedLines.size > 0 && !editor.isComposing()) formatComposed(editor, composedLines);
    }),
    editor.registerCommand(DROP_COMMAND, $noteDrop, COMMAND_PRIORITY_LOW),
    editor.registerCommand(
      CONTROLLED_TEXT_INSERTION_COMMAND,
      (inserted) =>
        typeof inserted !== "string" && inserted.inputType === "insertFromDrop" && $noteDrop(),
      COMMAND_PRIORITY_LOW,
    ),
  );
}

/** For a composition whose end did not touch its own lines, as when it is cancelled. */
function formatComposed(editor: LexicalEditor, composedLines: Set<NodeKey>): void {
  const keys = [...composedLines];
  composedLines.clear();
  editor.update(
    () => {
      for (const key of keys) $getNodeByKey(key)?.markDirty();
    },
    { tag: HISTORY_MERGE_TAG },
  );
}
