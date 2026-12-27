import type { PromptReferenceMatch } from "../prompt-syntax";
import { ConversationReferenceNode } from "./ConversationReferenceNode";
import { MentionNode } from "./MentionNode";
import type { PromptReferenceNode } from "./PromptReferenceNode";
import { SlashCommandNode } from "./SlashCommandNode";

/** The node of a reference: it sends exactly `raw`. */
export function $createReferenceNode({
  reference,
  raw,
}: Pick<PromptReferenceMatch, "reference" | "raw">): PromptReferenceNode {
  switch (reference.kind) {
    case "file":
      return new MentionNode(reference, raw);
    case "conversation":
      return new ConversationReferenceNode(reference, raw);
    case "command":
      return new SlashCommandNode(reference, raw);
  }
}
