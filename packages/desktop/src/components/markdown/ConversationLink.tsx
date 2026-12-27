import type { ReactElement, ReactNode } from "react";
import { useLinkRouting } from "@/components/links/LinkRoutingContext";
import { conversationReferenceHref } from "@/components/prompt-editor/conversation-reference";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { ConversationReferenceLink } from "./ConversationReferenceLink";
import { MachineConversationLink } from "./MachineConversationLink";

/**
 * A link to a conversation, opened on the machine whose transcript shows it.
 * `source` makes it a prompt's reference: `children` is then the token.
 */
export function ConversationLink({
  featureId,
  source,
  children,
}: {
  featureId: number;
  source?: string;
  children: ReactNode;
}): ReactElement {
  const routing = useLinkRouting();
  const machine = useMachineScope();
  const link = { featureId, href: conversationReferenceHref(featureId), source, children };
  return machine ? (
    <MachineConversationLink nodeId={machine} {...link} />
  ) : (
    <ConversationReferenceLink routing={routing} {...link} />
  );
}
