import { createContext, useContext } from "react";

/**
 * Identity of the agent session whose stream is being rendered, provided once
 * by `AgentSession` so deeply-nested leaves of virtualized rows (e.g. the
 * per-block context menu) can dispatch session-scoped actions without threading
 * the id through every prop. The value is stable per session, so consumers
 * memoized on it don't re-render during streaming.
 */
export interface AgentSessionContextValue {
  /** Store key for the session (`ws-feature-<id>`), or `null` outside a session. */
  wsSessionId: string | null;
  /** Feature whose conversation this is; scopes its sub-agent registry. */
  featureId: number | null;
  projectId?: number | null;
  /** The conversation's project, once its name is known; absent for another machine's. */
  projectName?: string;
  /**
   * Session actions for transcript affordances (Resume after a stop, an
   * error's recovery buttons). Identity-stable; no-ops outside a session.
   */
  sendPrompt: (text: string) => void;
  openModelPicker: () => void;
}

const noop = (): void => {};

const AgentSessionContext = createContext<AgentSessionContextValue>({
  wsSessionId: null,
  featureId: null,
  sendPrompt: noop,
  openModelPicker: noop,
});

export const AgentSessionProvider = AgentSessionContext.Provider;

export function useAgentSessionContext(): AgentSessionContextValue {
  return useContext(AgentSessionContext);
}

/**
 * The session whose stream the working cursor reports on, for a transcript
 * rendered outside a session scope (another machine's): naming it there would
 * also turn on the affordances that act on the session.
 */
const StreamSessionContext = createContext<string | null>(null);

export const StreamSessionProvider = StreamSessionContext.Provider;

export function useStreamSessionId(): string | null {
  const streamSessionId = useContext(StreamSessionContext);
  const { wsSessionId } = useAgentSessionContext();
  return streamSessionId ?? wsSessionId;
}
