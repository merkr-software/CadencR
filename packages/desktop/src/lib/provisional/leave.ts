/**
 * Leaving a new conversation nothing was put in deletes it, so opening one to
 * look leaves no trace. The service has the last word (`discard-empty`): text
 * just saved, a prompt sent or another device on it keeps the conversation.
 */
import type { QueryClient } from "@tanstack/react-query";
import { discardEmptyFeature } from "@/api/generated";
import { forgetDeletedFeature } from "@/components/project-feature-navigation";

/** Past the composer's own save delay: what was typed last is saved by then. */
const DISCARD_DELAY_MS = 800;

const pending = new Map<number, ReturnType<typeof setTimeout>>();
/** Those a prompt of this window is on its way to, or reached. */
const sent = new Set<number>();
const shown = new Set<number>();

/**
 * Its screen is up: whatever its composer says, it is not left. Returns what
 * to call once it is hidden.
 */
export function keepWhileShown(featureId: number): () => void {
  shown.add(featureId);
  return () => shown.delete(featureId);
}

/** It is on screen again. */
export function cancelDiscard(featureId: number): void {
  clearTimeout(pending.get(featureId));
  pending.delete(featureId);
}

export function discardWhenLeft(client: QueryClient, featureId: number): void {
  cancelDiscard(featureId);
  const timer = setTimeout(() => {
    pending.delete(featureId);
    if (sent.has(featureId) || shown.has(featureId)) return;
    discardEmptyFeature(featureId).then(
      ({ discarded }) => {
        if (discarded) forgetDeletedFeature(client, featureId);
      },
      // Nothing for the user to do: the service deletes it by itself later.
      () => undefined,
    );
  }, DISCARD_DELAY_MS);
  pending.set(featureId, timer);
}

/**
 * Its first prompt is on its way: the composer is empty and the service does
 * not know of it yet, but the conversation is anything but abandoned. Once it
 * left, the service may still take a while to accept it: this window no longer
 * asks to delete the conversation, which the service does later if it stays empty.
 */
export async function whileSending<T>(featureId: number, send: () => Promise<T>): Promise<T> {
  sent.add(featureId);
  try {
    return await send();
  } catch (error) {
    sent.delete(featureId);
    throw error;
  }
}
