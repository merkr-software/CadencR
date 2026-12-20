import type { FileReference } from "../prompt-syntax";
import { PromptReferenceNode, type SerializedPromptReferenceNode } from "./PromptReferenceNode";

/** An `@` reference to a file or a folder. */
export class MentionNode extends PromptReferenceNode<FileReference> {
  static getType(): string {
    return "mention";
  }

  static clone(node: MentionNode): MentionNode {
    return new MentionNode(node.__reference, node.__raw, node.__key);
  }

  static importJSON({ reference, raw }: SerializedPromptReferenceNode<FileReference>): MentionNode {
    return new MentionNode(reference, raw);
  }
}
