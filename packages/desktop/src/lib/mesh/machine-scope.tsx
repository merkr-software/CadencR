import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import { requireMachineClient } from "./machine-registry";
import type { FollowOwner } from "./remote-follow";

interface MachineScopeValue {
  nodeId: string;
  /** The conversation on screen, by that machine's id. */
  featureId: number;
}

/**
 * The machine whose conversation a subtree shows: null for this machine.
 * Ids inside it (a sender's conversation, a session) are that machine's, so a
 * component that would look one up here reads it from that machine instead.
 */
const MachineScopeContext = createContext<MachineScopeValue | null>(null);

export function MachineScope({
  nodeId,
  featureId,
  children,
}: MachineScopeValue & { children: ReactNode }): ReactElement {
  const value = useMemo(() => ({ nodeId, featureId }), [featureId, nodeId]);
  return <MachineScopeContext.Provider value={value}>{children}</MachineScopeContext.Provider>;
}

/** The machine of the conversation on screen here, or null for this machine's. */
export function useMachineScope(): string | null {
  return useContext(MachineScopeContext)?.nodeId ?? null;
}

/** The conversation on screen, by its machine's id, when it is another machine's. */
export function useMachineScopeFeatureId(): number | null {
  return useContext(MachineScopeContext)?.featureId ?? null;
}

/**
 * The conversation that follows others from the transcript on screen: this
 * machine's (its session context), or another machine's (`MachineScope`),
 * whose follows are read there.
 */
export function useFollowingConversation(): { featureId: number | null; owner: FollowOwner } {
  const { featureId } = useAgentSessionContext();
  const scope = useContext(MachineScopeContext);
  return useMemo(() => {
    if (scope === null) return { featureId, owner: null };
    const { nodeId } = scope;
    return {
      featureId: scope.featureId,
      owner: { nodeId, client: () => requireMachineClient(nodeId) },
    };
  }, [featureId, scope]);
}
