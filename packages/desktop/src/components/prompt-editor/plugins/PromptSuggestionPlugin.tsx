import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getRoot,
  COMMAND_PRIORITY_NORMAL,
  HISTORY_MERGE_TAG,
  KEY_TAB_COMMAND,
  SKIP_DOM_SELECTION_TAG,
} from "lexical";
import { getEditorText } from "../editor-utils";

/**
 * Tab accepts the suggestion shown in the empty prompt. Every other Tab is left
 * alone: Shift+Tab (the permission mode), a prompt with text in it (the menus
 * take Tab first, at a higher priority), a composition under way, and an empty
 * prompt with nothing suggested, where Tab moves the focus.
 */
export function PromptSuggestionPlugin({
  onAccept,
}: {
  /** Set while a suggestion shows. */
  onAccept: (() => void) | undefined;
}): null {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    if (!onAccept) return;
    // The history never undoes an editor's first change: give it the empty
    // prompt now, so that undo takes the accepted suggestion back out.
    editor.update(() => $getRoot().markDirty(), {
      tag: [HISTORY_MERGE_TAG, SKIP_DOM_SELECTION_TAG],
    });
    return editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        if (event.shiftKey || event.isComposing || !editor.isEditable()) return false;
        if (getEditorText() !== "") return false;
        event.preventDefault();
        onAccept();
        return true;
      },
      COMMAND_PRIORITY_NORMAL,
    );
  }, [editor, onAccept]);
  return null;
}
