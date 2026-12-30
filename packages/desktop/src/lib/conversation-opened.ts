/** The conversation's id, or its uuid when another machine runs it. */
export type OpenedConversation = number | string;

const listeners = new Set<(conversation: OpenedConversation) => void>();

/**
 * Hears every conversation opened on purpose (a row, the palette, a
 * notification), the one already on screen included, which changes no
 * pathname. Returns its unsubscribe function.
 */
export function onConversationOpened(
  listener: (conversation: OpenedConversation) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by whatever navigates to a conversation, once it asked the router to. */
export function announceConversationOpened(conversation: OpenedConversation): void {
  for (const listener of listeners) listener(conversation);
}
