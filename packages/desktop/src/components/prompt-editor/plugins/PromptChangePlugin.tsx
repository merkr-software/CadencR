import { useLayoutEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { HISTORY_MERGE_TAG } from "lexical";
import { getEditorText } from "../editor-utils";

/**
 * The prompt's text on every change of content. An update that only merges into
 * history (a draft drawn again when the commands arrive) reports nothing, unless
 * Lexical batched an edit into it.
 */
export function PromptChangePlugin({ onChange }: { onChange?: (text: string) => void }): null {
  const [editor] = useLexicalComposerContext();
  const reportedRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!onChange) return;
    reportedRef.current ??= editor.getEditorState().read(getEditorText);
    return editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves, prevEditorState, tags }) => {
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
        if (prevEditorState.isEmpty()) return;
        const text = editorState.read(getEditorText);
        if (tags.has(HISTORY_MERGE_TAG) && text === reportedRef.current) return;
        reportedRef.current = text;
        onChange(text);
      },
    );
  }, [editor, onChange]);
  return null;
}
