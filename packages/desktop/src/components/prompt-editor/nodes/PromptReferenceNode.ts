import {
  DecoratorNode,
  type DOMExportOutput,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from "lexical";
import { translateUi } from "@/lib/i18n/ui";
import { promptReferenceLabels, type PromptReference } from "../prompt-syntax";
import { dressPromptReference } from "../reference";

export type SerializedPromptReferenceNode<T extends PromptReference> = Spread<
  { reference: T; raw: string },
  SerializedLexicalNode
>;

/**
 * A reference in the draft: the eye sees a short label, `getTextContent()` is
 * the exact text the prompt sends.
 *
 * A decorator and not a text node, because Lexical counts a text node's caret
 * offsets in `getTextContent()`: with a label of another length, a selection
 * ending in one would copy a truncated reference. A decorator has no inside: the
 * caret steps over it and it is copied or deleted whole. React renders nothing
 * in it. Its label depends on the other references of the prompt, so it is not
 * part of the node: `PromptReferencesPlugin` writes it to the element.
 */
export abstract class PromptReferenceNode<
  T extends PromptReference = PromptReference,
> extends DecoratorNode<null> {
  __reference: T;
  __raw: string;

  constructor(reference: T, raw: string, key?: NodeKey) {
    super(key);
    this.__reference = reference;
    this.__raw = raw;
  }

  getReference(): T {
    return this.__reference;
  }

  getTextContent(): string {
    return this.__raw;
  }

  /** One arrow crosses it, instead of one to select it and one to leave it. */
  isKeyboardSelectable(): boolean {
    return false;
  }

  createDOM(): HTMLElement {
    const element = document.createElement("span");
    element.textContent = promptReferenceLabels([this.__reference])[0];
    dressPromptReference(element, this.__reference, translateUi);
    return element;
  }

  updateDOM(): boolean {
    return false;
  }

  exportDOM(): DOMExportOutput {
    const element = document.createElement("span");
    element.textContent = this.__raw;
    return { element };
  }

  exportJSON(): SerializedPromptReferenceNode<T> {
    return { ...super.exportJSON(), reference: this.__reference, raw: this.__raw };
  }
}

export function $isPromptReferenceNode(
  node: LexicalNode | null | undefined,
): node is PromptReferenceNode {
  return node instanceof PromptReferenceNode;
}
