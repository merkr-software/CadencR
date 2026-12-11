import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";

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
