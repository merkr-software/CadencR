import { useEffect } from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import {
  releaseFirstPrompt,
  returnFirstPrompt,
  settleFirstPrompt,
  takeFirstPrompt,
  withFirstPromptLock,
  type PendingFirstPrompt,
} from "@/lib/mesh/pending-first-prompt";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { markFirstPromptSending } from "./first-prompt-progress";
import { sendFirstPrompt } from "./remote-first-prompt";

/** Gives a prompt that was not sent back to its conversation's composer; false when none is on screen. */
export type RestoreFirstPrompt = (prompt: PendingFirstPrompt) => boolean;

function messageNotSent(): string {
  return translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent");
}

async function runFirstPrompt(
  sessionId: string,
  projectPath: string,
  restore: { readonly current: RestoreFirstPrompt },
): Promise<void> {
  const prompt = takeFirstPrompt(sessionId);
  if (!prompt) return;
  markFirstPromptSending(sessionId, true);
  try {
    // Unknown (the machine has not shown it yet): kept, and checked against its history next time.
    if (await sendFirstPrompt(sessionId, projectPath, prompt)) settleFirstPrompt(sessionId);
    else releaseFirstPrompt(sessionId, prompt);
  } catch (error) {
    toastError(error, messageNotSent());
    // Back in its own composer (its uuid and branch kept for the next send
    // there), or kept to try again when the conversation reopens.
    if (restore.current(prompt)) returnFirstPrompt(sessionId, prompt);
    else releaseFirstPrompt(sessionId, prompt);
  } finally {
    markFirstPromptSending(sessionId, false);
  }
}

/**
 * The first prompt of a conversation this device started on the machine,
 * sent once the session is bound and connected (again after a reconnect
 * while it is still unconfirmed). One window of this device sends it at a
 * time; a failure gives the whole prompt back to this conversation's
 * composer.
 */
export function useRemoteFirstPrompt(
  sessionId: string,
  serverSessionId: string,
  projectPath: string,
  onFailed: RestoreFirstPrompt,
): void {
  const restore = useLatestRef(onFailed);
  const isConnected = useWsSessionStore((state) => state.sessions[sessionId]?.isConnected ?? false);
  // Its saved history first: what the machine already holds is checked before anything is sent.
  const persistedLoaded = useWsSessionStore(
    (state) => state.sessions[sessionId]?.persistedLoaded ?? false,
  );
  useEffect(() => {
    if (serverSessionId === "" || !isConnected || !persistedLoaded) return;
    withFirstPromptLock(sessionId, () => runFirstPrompt(sessionId, projectPath, restore)).catch(
      (error: unknown) => toastError(error, messageNotSent()),
    );
  }, [isConnected, persistedLoaded, projectPath, restore, serverSessionId, sessionId]);
}
