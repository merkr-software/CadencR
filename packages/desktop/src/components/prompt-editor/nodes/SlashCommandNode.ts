import type { CommandReference } from "../prompt-syntax";
import { PromptReferenceNode, type SerializedPromptReferenceNode } from "./PromptReferenceNode";

/** A `/command` or a `$skill`. */
export class SlashCommandNode extends PromptReferenceNode<CommandReference> {
  static getType(): string {
    return "slash-command";
  }

  static clone(node: SlashCommandNode): SlashCommandNode {
    return new SlashCommandNode(node.__reference, node.__raw, node.__key);
  }

  static importJSON({
    reference,
    raw,
  }: SerializedPromptReferenceNode<CommandReference>): SlashCommandNode {
    return new SlashCommandNode(reference, raw);
  }
}
