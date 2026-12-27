import { useLayoutEffect, useState, type ReactNode } from "react";
import {
  $createTextNode,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  type LexicalEditor,
  type TextNode,
} from "lexical";
import { shallow } from "zustand/shallow";
import { $createReferenceNode } from "../nodes/create-reference-node";
import { serializePromptReference, type PromptReference } from "../prompt-syntax";
import { composerPopoverPlacement } from "./composer-popover-placement";

/** Result of matching a trigger character (e.g. `@` or `/`) before the cursor. */
interface TriggerMatch {
  query: string;
  triggerOffset: number;
}

/** Conversation titles hold spaces, so only `@@` lets its query run past one. */
const SPACED_TRIGGER = "@@";

/** Where a `@@` query ends although spaces don't end it: at a line or at the next trigger. */
const SPACED_QUERY_END = /^\s|\n|\s[@/$]/;

/** A word the trigger would continue may end in the sibling before this node, as may a reference. */
function followsWord(node: TextNode, triggerOffset: number): boolean {
  const before =
    triggerOffset > 0
      ? node.getTextContent()[triggerOffset - 1]
      : node.getPreviousSibling()?.getTextContent().at(-1);
  return before !== undefined && !/\s/.test(before);
}

/**
 * Finds `<triggerChar>query` text before the cursor in the given text node.
 * The trigger must be at the start of text or preceded by whitespace.
 * Returns null if no valid trigger is found.
 */
export function getTriggerMatch(
  anchorNode: TextNode,
  anchorOffset: number,
  triggerChar: string,
): TriggerMatch | null {
  const text = anchorNode.getTextContent().slice(0, anchorOffset);
  const idx = text.lastIndexOf(triggerChar);
  if (idx === -1 || followsWord(anchorNode, idx)) return null;

  const query = text.slice(idx + triggerChar.length);
  const queryEnd = triggerChar === SPACED_TRIGGER ? SPACED_QUERY_END : /\s/;
  if (queryEnd.test(query)) return null;

  return { query, triggerOffset: idx };
}

/**
 * Replaces the trigger text (e.g. `@query` or `/query`) in the current selection
 * with the token of `reference`. Moves the cursor after it.
 */
export function replaceTriggerWithReference(
  editor: LexicalEditor,
  triggerChar: string,
  reference: PromptReference,
  onDone: () => void,
): void {
  editor.update(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;

    const anchor = selection.anchor;
    const node = anchor.getNode();
    if (!$isTextNode(node)) return;

    const match = getTriggerMatch(node, anchor.offset, triggerChar);
    if (!match) return;

    const triggerEnd = match.triggerOffset + triggerChar.length + match.query.length;
    const token = $createReferenceNode({ reference, raw: serializePromptReference(reference) });

    const splitPoints = [match.triggerOffset, triggerEnd].filter(
      (p) => p > 0 && p < node.getTextContentSize(),
    );
    const parts = node.splitText(...splitPoints);

    let targetIndex = 0;
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const len = parts[i].getTextContentSize();
      if (offset <= match.triggerOffset && match.triggerOffset < offset + len) {
        targetIndex = i;
        break;
      }
      offset += len;
    }

    parts[targetIndex].replace(token);
    // Insert a trailing space so the cursor has a proper text position
    // after the token node (which has canInsertTextAfter() = false).
    const spaceNode = $createTextNode(" ");
    token.insertAfter(spaceNode);
    spaceNode.select();
  });

  onDone();
}

/** Where a typeahead popover sits: at the composer card's width, rising from `bottom`. */
export interface ComposerPopoverAnchor {
  left: number;
  width: number;
  bottom: number;
  maxHeight: number;
}

/** A one-line list (files, conversations) wider than this only adds emptiness. */
export const LIST_POPOVER_MAX_WIDTH = 560;

/** Positions a typeahead popover at its anchor (see `useComposerPopoverAnchor`). */
export function AnchoredPopover({
  anchor,
  maxWidth,
  children,
}: {
  anchor: ComposerPopoverAnchor;
  maxWidth?: number;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed z-50"
      style={{
        left: anchor.left,
        top: anchor.bottom,
        width: anchor.width,
        maxWidth,
        transform: "translateY(-100%)",
      }}
    >
      {children}
    </div>
  );
}

/** Top of the caret's line when the selection sits in `root`. */
function caretLineTop(root: HTMLElement): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const node = selection.anchorNode;
  if (!node || !root.contains(node)) return null;
  const lineRect = selection.getRangeAt(0).getClientRects()[0];
  if (lineRect) return lineRect.top;
  // A caret in an empty paragraph has no client rect: use the paragraph's.
  const element = node instanceof Element ? node : node.parentElement;
  return element ? element.getBoundingClientRect().top : null;
}

/**
 * Tracks where a typeahead popover goes while `active`, so fixed popovers can
 * escape composer overflow yet stay prompt-width. Uses ResizeObserver +
 * scroll/resize (rAF-coalesced, equality-gated) — not Lexical updates. Also
 * follows the caret's line and the visual viewport: on a phone, the keyboard
 * moves the card without resizing it, and a tall draft leaves no room above it
 * (see `composerPopoverPlacement`).
 */
export function useComposerPopoverAnchor(
  editor: LexicalEditor,
  active: boolean,
): ComposerPopoverAnchor | null {
  const [rect, setRect] = useState<ComposerPopoverAnchor | null>(null);

  useLayoutEffect(() => {
    if (!active) {
      setRect(null);
      return;
    }

    const root = editor.getRootElement();
    const anchor =
      (root?.closest("[data-composer-card]") as HTMLElement | null) ??
      (root?.closest("[data-prompt-editor-anchor]") as HTMLElement | null) ??
      root?.parentElement ??
      root;
    if (!root || !anchor) return;

    let frame: number | null = null;
    let last: ComposerPopoverAnchor | null = null;
    const vv = window.visualViewport;

    const sync = (): void => {
      frame = null;
      const card = anchor.getBoundingClientRect();
      const viewportTop = vv?.offsetTop ?? 0;
      const next = {
        left: card.left,
        width: card.width,
        ...composerPopoverPlacement({
          cardTop: card.top,
          caretTop: caretLineTop(root),
          viewportTop,
          viewportBottom: vv ? viewportTop + vv.height : window.innerHeight,
        }),
      };
      if (shallow(last, next)) return;
      last = next;
      setRect(next);
    };
    const schedule = (): void => {
      if (frame !== null) return;
      frame = requestAnimationFrame(sync);
    };

    sync();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(anchor);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    document.addEventListener("selectionchange", schedule);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      document.removeEventListener("selectionchange", schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [active, editor]);

  return rect;
}
