import { toast } from "@/lib/toast";
import { sessionToastScope } from "@/lib/ws-session-id";
import { apiErrorMessage } from "@/lib/api-errors";
import { historyReadText } from "@/lib/history-read-error";
import { translateUi } from "@/lib/i18n/ui";

export interface SessionPresentationEffects {
  onUserPromptDispatched(featureId: number): void;
}

let installed: { effects: SessionPresentationEffects } | undefined;

/** The application composition root owns this registration and its teardown. */
export function installSessionPresentationEffects(effects: SessionPresentationEffects): () => void {
  if (installed) throw new Error("Session presentation effects are already installed.");
  const registration = { effects };
  installed = registration;
  return () => {
    if (installed === registration) installed = undefined;
  };
}

export const sessionPresentationEffects: SessionPresentationEffects = {
  onUserPromptDispatched(featureId) {
    if (!installed) throw new Error("Session presentation effects have not been installed.");
    installed.effects.onUserPromptDispatched(featureId);
  },
};

export function showTailRepairFailure(
  sessionId: string,
  featureId: number | null,
  error: unknown,
): void {
  toast.error(
    translateUi("conversation.history.refreshError", "Could not refresh this conversation"),
    {
      id: `tail-repair:${sessionId}`,
      scope: { featureId },
      description: apiErrorMessage(error, historyReadText({ issue: "incomplete" }, translateUi)),
    },
  );
}

export function showInvalidTurn(sessionId: string): void {
  toast.error(
    translateUi(
      "conversation.stream.invalidTurn",
      "The agent sent an invalid turn-complete update. The conversation was not changed.",
    ),
    { scope: sessionToastScope(sessionId) },
  );
}

export function showPersistenceRepairFailure(sessionId: string): void {
  toast.error(
    translateUi(
      "conversation.history.couldNotRefresh",
      "Conversation history was saved, but its display could not be refreshed. Reconnect to retry.",
    ),
    { scope: sessionToastScope(sessionId) },
  );
}
