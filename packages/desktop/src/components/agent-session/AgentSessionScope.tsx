import type { ReactElement, ReactNode } from "react";
import type { AgentBlockData } from "@/types/agent-block";
import { ConversationUiActionsContext } from "@/components/generative-ui/ConversationUiActionsContext";
import { useUiSubmissionSync } from "@/components/generative-ui/useUiSubmissionSync";
import { AgentSessionProvider, type AgentSessionContextValue } from "./agent-session-context";
import { SubagentLinkContext, type SubagentLink } from "./subagent-reveal";
import { useConversationUiActionsValue } from "./useConversationUiActionsValue";

interface AgentSessionScopeState {
  agentSessionContextValue: AgentSessionContextValue;
  subagentLink: SubagentLink;
  projectPath: string | undefined;
  sendUiSubmission: (text: string, messageUuid: string) => Promise<void>;
}

/**
 * The contexts a session's transcript and composer share: its identity and
 * actions, the sub-agent link, and what its `cadencr-ui` widgets may do
 * (with the answers they already sent, read from `blocks`).
 */
export function AgentSessionScope({
  state,
  blocks,
  children,
}: {
  state: AgentSessionScopeState;
  blocks: readonly AgentBlockData[];
  children: ReactNode;
}): ReactElement {
  const { agentSessionContextValue: session } = state;
  const uiActions = useConversationUiActionsValue({
    wsSessionId: session.wsSessionId ?? undefined,
    featureId: session.featureId ?? undefined,
    projectPath: state.projectPath,
    sendUiSubmission: state.sendUiSubmission,
  });
  useUiSubmissionSync(uiActions.scope, blocks);
  return (
    <AgentSessionProvider value={session}>
      <ConversationUiActionsContext.Provider value={uiActions}>
        <SubagentLinkContext.Provider value={state.subagentLink}>
          {children}
        </SubagentLinkContext.Provider>
      </ConversationUiActionsContext.Provider>
    </AgentSessionProvider>
  );
}
