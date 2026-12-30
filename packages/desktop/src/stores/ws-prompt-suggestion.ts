import type { SessionEntry } from "./ws-session-types";

/**
 * Whether the conversation is at rest, waiting for the user's next message and
 * nothing else: no turn, no question, no permission, no plan to approve.
 */
export function canHoldPromptSuggestion(session: SessionEntry): boolean {
  const { phase } = session.lifecycle;
  return (
    session.isConnected &&
    (phase === "terminal" || phase === "idle") &&
    !session.pendingPermission &&
    session.pendingQuestions.length === 0 &&
    !session.pendingPlanApproval
  );
}

/**
 * The agent's suggested next message answers one turn's end. Anything that
 * moves the conversation past that point drops it for good: a new turn, a
 * gate, a lost connection (what happened meanwhile is unknown), another
 * session, agent or model, or messages taken back by a rewind. Every session
 * change goes through here, so the common case is one comparison.
 */
export function expirePromptSuggestion(prev: SessionEntry, next: SessionEntry): SessionEntry {
  if (next.promptSuggestion === null) return next;
  const stands =
    canHoldPromptSuggestion(next) &&
    next.sessionDbId === prev.sessionDbId &&
    next.currentSelection?.providerId === prev.currentSelection?.providerId &&
    next.currentSelection?.modelId === prev.currentSelection?.modelId &&
    next.blocks.length >= prev.blocks.length;
  return stands ? next : { ...next, promptSuggestion: null };
}
