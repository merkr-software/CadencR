import type { ReactElement, ReactNode } from "react";
import { ConversationUiActionsContext } from "@/components/generative-ui/ConversationUiActionsContext";
import { useUiSubmissionSync } from "@/components/generative-ui/useUiSubmissionSync";
import { McpServerScope } from "@/lib/mcp-server-scope";
import { AgentSessionProvider, type AgentSessionContextValue } from "./agent-session-context";
import { SubagentLinkContext, type SubagentLink } from "./subagent-reveal";
import type { AgentSessionProps } from "./types";
import { useConversationUiActionsValue } from "./useConversationUiActionsValue";

interface AgentSessionScopeState {
  agentSessionContextValue: AgentSessionContextValue;
  subagentLink: SubagentLink;
  projectPath: string | undefined;
  sendUiSubmission: (text: string, messageUuid: string) => Promise<void>;
}

/**
 * The contexts a session's transcript and composer share: its identity and
 * actions, the sub-agent link, what its `cadencr-ui` widgets may do
 * (with the answers they already sent, read from `blocks`), and where the
 * MCP servers its calls name are set (`runtimeProvider` in `projectId`).
 */
export function AgentSessionScope({
  state,
  session: { blocks, runtimeProvider, projectId },
  children,
}: {
  state: AgentSessionScopeState;
  session: Pick<AgentSessionProps, "blocks" | "runtimeProvider" | "projectId">;
  children: ReactNode;
}): ReactElement {
  const { agentSessionContextValue } = state;
  const uiActions = useConversationUiActionsValue({
    wsSessionId: agentSessionContextValue.wsSessionId ?? undefined,
    featureId: agentSessionContextValue.featureId ?? undefined,
    projectPath: state.projectPath,
    sendUiSubmission: state.sendUiSubmission,
  });
  useUiSubmissionSync(uiActions.scope, blocks);
  return (
    <AgentSessionProvider value={agentSessionContextValue}>
      <ConversationUiActionsContext.Provider value={uiActions}>
        <SubagentLinkContext.Provider value={state.subagentLink}>
          <McpServerScope providerId={runtimeProvider ?? undefined} projectId={projectId}>
            {children}
          </McpServerScope>
        </SubagentLinkContext.Provider>
      </ConversationUiActionsContext.Provider>
    </AgentSessionProvider>
  );
}
