import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  COMMAND_PRIORITY_NORMAL,
  KEY_ENTER_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ARROW_DOWN_COMMAND,
  type LexicalCommand,
} from "lexical";
import { setEditorText } from "../editor-utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { PromptEditorSyntax } from "../prompt-command-syntax";

interface KeyboardShortcutsPluginProps {
  onEnterSend?: () => boolean;
  /** ⌘/Ctrl+Enter — queue while the agent works; falls back to `onEnterSend`. */
  onModEnterSend?: () => boolean;
  onArrowUp?: () => string | null;
  onArrowDown?: () => string | null;
  /**
   * True while the editor shows an untouched history entry: ↑/↓ then keep
   * walking history wherever the caret is, so one press per entry suffices.
   */
  isBrowsingHistory?: () => boolean;
  /** How a recalled prompt is drawn. Keep it stable. */
  syntax: PromptEditorSyntax;
}

/** A `<br>` gives an empty line its height, or the caret its place after a token. */
function isScaffolding(node: Node): boolean {
  return node.nodeName === "BR";
}

/** Whether a line or text stands before (after) the caret, anywhere up to the root. */
function hasContentInDirection(
  rootElement: HTMLElement,
  anchor: Node,
  offset: number,
  boundary: "start" | "end",
): boolean {
  const isContent = (node: ChildNode): boolean => !isScaffolding(node);
  if (anchor.nodeType === Node.TEXT_NODE) {
    if (boundary === "start" ? offset > 0 : offset < (anchor.textContent?.length ?? 0)) return true;
  } else {
    const children = [...anchor.childNodes];
    const beside = boundary === "start" ? children.slice(0, offset) : children.slice(offset);
    if (beside.some(isContent)) return true;
  }
  for (
    let current: Node | null = anchor;
    current && current !== rootElement;
    current = current.parentNode
  ) {
    let sibling = boundary === "start" ? current.previousSibling : current.nextSibling;
    while (sibling && !isContent(sibling)) {
      sibling = boundary === "start" ? sibling.previousSibling : sibling.nextSibling;
    }
    if (sibling) return true;
  }
  return false;
}

function isCursorAtDocumentBoundary(
  editor: ReturnType<typeof useLexicalComposerContext>[0],
  boundary: "start" | "end",
): boolean {
  const rootElement = editor.getRootElement();
  if (!rootElement) return false;

  const selection = rootElement.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;

  const anchorNode = selection.anchorNode;
  if (!anchorNode || !rootElement.contains(anchorNode)) return false;
  return !hasContentInDirection(rootElement, anchorNode, selection.anchorOffset, boundary);
}

/**
 * Handles Enter-to-send and arrow key prompt history at COMMAND_PRIORITY_NORMAL.
 * Popover plugins (mention, slash) register at COMMAND_PRIORITY_HIGH and will
 * intercept first when their popovers are open.
 */
export function KeyboardShortcutsPlugin({
  onEnterSend,
  onModEnterSend,
  onArrowUp,
  onArrowDown,
  isBrowsingHistory,
  syntax,
}: KeyboardShortcutsPluginProps) {
  const [editor] = useLexicalComposerContext();
  // On phones the soft keyboard has no Shift+Enter, so plain Enter must insert
  // a newline (returning false lets Lexical's default handler do it) and the
  // visible Send button becomes the only way to submit. Mention/slash popovers
  // register at COMMAND_PRIORITY_HIGH and still intercept Enter to confirm.
  const isMobile = useIsMobile();

  useEffect(() => {
    const unregisterEnter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        if (event?.shiftKey) return false;
        if (onModEnterSend && (event?.metaKey || event?.ctrlKey)) {
          event.preventDefault();
          return onModEnterSend();
        }
        if (isMobile) return false;
        if (!onEnterSend) return false;
        event?.preventDefault();
        return onEnterSend();
      },
      COMMAND_PRIORITY_NORMAL,
    );

    function registerArrowHandler(
      command: LexicalCommand<KeyboardEvent>,
      callback: (() => string | null) | undefined,
      boundary: "start" | "end",
    ) {
      return editor.registerCommand(
        command,
        (event) => {
          if (!callback || event?.metaKey || event?.altKey) return false;
          if (!isBrowsingHistory?.() && !isCursorAtDocumentBoundary(editor, boundary)) return false;
          const result = callback();
          event?.preventDefault();
          if (result === null) return true;
          setEditorText(editor, result, syntax);
          return true;
        },
        COMMAND_PRIORITY_NORMAL,
      );
    }

    const unregisterUp = registerArrowHandler(KEY_ARROW_UP_COMMAND, onArrowUp, "start");
    const unregisterDown = registerArrowHandler(KEY_ARROW_DOWN_COMMAND, onArrowDown, "end");

    return () => {
      unregisterEnter();
      unregisterUp();
      unregisterDown();
    };
  }, [
    editor,
    isBrowsingHistory,
    isMobile,
    onArrowDown,
    onArrowUp,
    onEnterSend,
    onModEnterSend,
    syntax,
  ]);

  return null;
}
