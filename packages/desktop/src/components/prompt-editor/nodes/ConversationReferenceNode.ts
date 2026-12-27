import type { LexicalNode } from "lexical";
import type { ConversationReference } from "../prompt-syntax";
import { PromptReferenceNode, type SerializedPromptReferenceNode } from "./PromptReferenceNode";

/** An `@@` reference to another conversation. */
export class ConversationReferenceNode extends PromptReferenceNode<ConversationReference> {
  static getType(): string {
    return "conversation-reference";
  }

  static clone(node: ConversationReferenceNode): ConversationReferenceNode {
    return new ConversationReferenceNode(node.__reference, node.__raw, node.__key);
  }

  static importJSON({
    reference,
    raw,
  }: SerializedPromptReferenceNode<ConversationReference>): ConversationReferenceNode {
    return new ConversationReferenceNode(reference, raw);
  }

  getFeatureId(): number {
    return this.__reference.featureId;
  }
}

export function $isConversationReferenceNode(
  node: LexicalNode | null | undefined,
): node is ConversationReferenceNode {
  return node instanceof ConversationReferenceNode;
}
