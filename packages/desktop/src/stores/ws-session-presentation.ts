import type { ReactNode } from "react";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/api-errors";
import { historyReadText } from "@/lib/history-read-error";
import { translateUi } from "@/lib/i18n/ui";

export interface SessionPresentationEffects {
  onUserPromptDispatched(featureId: number): void;
  /** Desktop can identify hidden conversations. Standalone stores use plain text. */
  describeError?(featureId: number | undefined, detail: string): ReactNode;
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
  describeError(featureId, detail) {
    return installed?.effects.describeError?.(featureId, detail) ?? detail;
  },
  onUserPromptDispatched(featureId) {
    if (!installed) throw new Error("Session presentation effects have not been installed.");
    installed.effects.onUserPromptDispatched(featureId);
  },
};

export function showTailRepairFailure(
  presentation: SessionPresentationEffects | undefined,
  sessionId: string,
  featureId: number | null,
  error: unknown,
): void {
  const detail = apiErrorMessage(error, historyReadText({ issue: "incomplete" }, translateUi));
  toast.error(
    translateUi("conversation.history.refreshError", "Could not refresh this conversation"),
    {
      id: `tail-repair:${sessionId}`,
      description: presentation?.describeError?.(featureId ?? undefined, detail) ?? detail,
    },
  );
}

export function showInvalidTurn(): void {
  toast.error(
    translateUi(
      "conversation.stream.invalidTurn",
      "The agent sent an invalid turn-complete update. The conversation was not changed.",
    ),
  );
}

export function showPersistenceRepairFailure(): void {
  toast.error(
    translateUi(
      "conversation.history.couldNotRefresh",
      "Conversation history was saved, but its display could not be refreshed. Reconnect to retry.",
    ),
  );
}
