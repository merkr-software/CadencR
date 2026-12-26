import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { useMachineScope } from "@/lib/mesh/machine-scope";

/** Where a conversation's MCP servers are set: a server name means nothing outside it. */
export interface McpServerScopeValue {
  /** The agent provider running the conversation, once known. */
  providerId: string | undefined;
  /** Its project, by the id of the machine it runs on. */
  projectId: number | undefined;
  /** The other machine of the mesh it runs on (its node id); none for this one. */
  machine: string | undefined;
  /** That machine answers now. */
  reachable: boolean;
}

const NO_SCOPE: McpServerScopeValue = {
  providerId: undefined,
  projectId: undefined,
  machine: undefined,
  reachable: false,
};

const McpServerScopeContext = createContext<McpServerScopeValue>(NO_SCOPE);

/** The conversation whose tool calls and MCP servers `children` show. */
export function McpServerScope({
  providerId,
  projectId,
  reachable = true,
  children,
}: Pick<McpServerScopeValue, "providerId" | "projectId"> &
  Partial<Pick<McpServerScopeValue, "reachable">> & {
    children: ReactNode;
  }): ReactElement {
  const machine = useMachineScope() ?? undefined;
  const value = useMemo(
    () => ({ providerId, projectId, machine, reachable }),
    [machine, projectId, providerId, reachable],
  );
  return <McpServerScopeContext.Provider value={value}>{children}</McpServerScopeContext.Provider>;
}

export function useMcpServerScope(): McpServerScopeValue {
  return useContext(McpServerScopeContext);
}
