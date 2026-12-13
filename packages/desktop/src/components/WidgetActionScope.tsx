import type { ReactNode } from "react";
import { ConversationUiActionsContext } from "@/components/generative-ui/ConversationUiActionsContext";
import { isVisualArtifactCarrier } from "@/lib/visual-artifact";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * Only the agent's own reply runs its `cadencr-ui` widgets' actions, and only
 * its own visuals (a fence in its reply, a visual it made) open the
 * conversation's files: a widget drafted in thinking, pasted in a user bubble,
 * written by a sub-agent (inside its tool card) or by another session (a reply
 * card) keeps its local state and answers no one.
 */
export function WidgetActionScope({
  block,
  children,
}: {
  block: AgentBlockData;
  children: ReactNode;
}): ReactNode {
  const ownsActions = block.type === "text" || isVisualArtifactCarrier(block);
  if (ownsActions && !block.parentToolUseId) return children;
  return (
    <ConversationUiActionsContext.Provider value={null}>
      {children}
    </ConversationUiActionsContext.Provider>
  );
}
