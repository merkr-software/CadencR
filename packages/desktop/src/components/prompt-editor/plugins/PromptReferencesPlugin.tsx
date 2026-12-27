import { useEffect, useLayoutEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createRangeSelection,
  $getNearestNodeFromDOMNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_LOW,
  DRAGSTART_COMMAND,
  isDOMNode,
  mergeRegister,
  type LexicalEditor,
  type NodeKey,
  type NodeMutation,
} from "lexical";
import { useProjectName } from "@/hooks/useProjectColor";
import { ConversationReferenceNode } from "../nodes/ConversationReferenceNode";
import { MentionNode } from "../nodes/MentionNode";
import { $isPromptReferenceNode, type PromptReferenceNode } from "../nodes/PromptReferenceNode";
import { SlashCommandNode } from "../nodes/SlashCommandNode";
import { promptReferenceLabels } from "../prompt-syntax";
import { shortReferenceLabel } from "../short-reference-label";

/** What reference tokens do together: tell each other apart, and be selected whole. */
export function PromptReferencesPlugin({ projectId }: { projectId: number | undefined }): null {
  const [editor] = useLexicalComposerContext();
  const currentProject = useProjectName(projectId);
  // Layout effects: a token never paints with the label it has on its own.
  useLayoutEffect(() => registerLabels(editor, currentProject), [currentProject, editor]);
  useLayoutEffect(() => registerSelectedLook(editor), [editor]);
  useEffect(() => registerPointer(editor), [editor]);
  return null;
}

const REFERENCE_NODES = [MentionNode, SlashCommandNode, ConversationReferenceNode] as const;

function registerReferenceMutations(
  editor: LexicalEditor,
  listener: (mutations: ReadonlyMap<NodeKey, NodeMutation>) => void,
): () => void {
  return mergeRegister(
    ...REFERENCE_NODES.map((klass) => editor.registerMutationListener(klass, listener)),
  );
}

function $references(): PromptReferenceNode[] {
  return $getRoot()
    .getChildren()
    .flatMap((line) => ($isElementNode(line) ? line.getChildren() : []))
    .filter($isPromptReferenceNode);
}

/** Keeps every label as short as the prompt allows whenever a reference comes or goes. */
function registerLabels(editor: LexicalEditor, currentProject: string | undefined): () => void {
  const writeLabels = (): void => {
    const references = $references();
    const labels = promptReferenceLabels(
      references.map((node) => node.getReference()),
      { currentProject },
    );
    for (const [index, node] of references.entries()) {
      const element = editor.getElementByKey(node.getKey());
      const label = shortReferenceLabel(labels[index], node.getReference());
      if (element && element.textContent !== label) element.textContent = label;
    }
  };
  return registerReferenceMutations(editor, () => editor.getEditorState().read(writeLabels));
}

/**
 * Marks the tokens a selection covers. The browser paints a selection behind
 * the label only, which leaves the glyph and the padding out of it.
 */
function registerSelectedLook(editor: LexicalEditor): () => void {
  const mounted = new Set<NodeKey>();
  let selected = new Set<HTMLElement>();
  const $selectedElements = (): Set<HTMLElement> => {
    const elements = new Set<HTMLElement>();
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || selection.isCollapsed()) return elements;
    for (const node of selection.getNodes()) {
      const element = $isPromptReferenceNode(node) ? editor.getElementByKey(node.getKey()) : null;
      if (element) elements.add(element);
    }
    return elements;
  };
  return mergeRegister(
    registerReferenceMutations(editor, (mutations) => {
      for (const [key, mutation] of mutations) {
        if (mutation === "destroyed") mounted.delete(key);
        else mounted.add(key);
      }
    }),
    editor.registerUpdateListener(({ editorState }) => {
      if (mounted.size === 0 && selected.size === 0) return;
      const next = editorState.read($selectedElements);
      for (const element of selected) {
        if (!next.has(element)) element.removeAttribute("data-selected");
      }
      for (const element of next) element.setAttribute("data-selected", "");
      selected = next;
    }),
  );
}

/** Selects from `start` to `end` of a reference: 0 is before it, 1 after it. */
function $selectReference(node: PromptReferenceNode, start: 0 | 1, end: 0 | 1): void {
  const line = node.getParentOrThrow().getKey();
  const index = node.getIndexWithinParent();
  const selection = $createRangeSelection();
  selection.anchor.set(line, index + start, "element");
  selection.focus.set(line, index + end, "element");
  $setSelection(selection);
}

function $isOnlySelection(node: PromptReferenceNode): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !node.isSelected(selection)) return false;
  return selection.getTextContent() === node.getTextContent();
}

/**
 * A click selects a reference. One more puts the caret on the side it fell on:
 * a finger has no other way to reach the start of a line that a token begins.
 */
function registerPointer(editor: LexicalEditor): () => void {
  let wasSelected = false;
  // Before Lexical's own listener: on a phone, a token focused any later is
  // selected without a keyboard. It is not editable, so a press focuses nothing.
  const press = ({ target }: MouseEvent): void => {
    const root = editor.getRootElement();
    if (!root || !isDOMNode(target)) return;
    const isReference = editor.read(() => {
      const node = $getNearestNodeFromDOMNode(target);
      wasSelected = $isPromptReferenceNode(node) && $isOnlySelection(node);
      return $isPromptReferenceNode(node);
    });
    if (isReference && editor.isEditable() && document.activeElement !== root) root.focus();
  };
  return mergeRegister(
    editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("mousedown", press, true);
      root?.addEventListener("mousedown", press, true);
    }),
    editor.registerCommand(
      CLICK_COMMAND,
      ({ clientX, detail, shiftKey, target }) => {
        if (shiftKey || !isDOMNode(target)) return false;
        const node = $getNearestNodeFromDOMNode(target);
        if (!$isPromptReferenceNode(node)) return false;
        const box = editor.getElementByKey(node.getKey())?.getBoundingClientRect();
        if (wasSelected && detail < 2 && box) {
          const side = clientX < box.left + box.width / 2 ? 0 : 1;
          $selectReference(node, side, side);
        } else {
          $selectReference(node, 0, 1);
        }
        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
    editor.registerCommand(
      DRAGSTART_COMMAND,
      ({ dataTransfer }) => {
        // The browser would carry what it shows: the short labels.
        const text = $getSelection()?.getTextContent();
        if (dataTransfer && text) dataTransfer.setData("text/plain", text);
        return false;
      },
      COMMAND_PRIORITY_LOW,
    ),
  );
}
