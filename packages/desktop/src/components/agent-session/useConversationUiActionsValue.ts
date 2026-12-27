import { useMemo } from "react";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { useTerminalStore } from "@/hooks/useTerminalState";
import { useLatestRef } from "@/hooks/useLatestRef";
import { nextSubmissionAttempt, waitForWidgetSubmission } from "@/lib/generative-ui/ui-state-store";
import { buildUiSubmissionText, uiSubmissionMessageUuid } from "@/lib/generative-ui/ui-submission";
import { trackPane } from "@/lib/feature-usage";
import { translateUi } from "@/lib/i18n/ui";
import { activateBuiltinFeatureTab } from "@/lib/plugin-tabs/builtin-fallback";

/** How long a sent answer may take to show in the transcript before the widget unlocks. */
const ECHO_TIMEOUT_MS = 15_000;

interface ConversationUiActionsInputs {
  wsSessionId: string | undefined;
  featureId: number | undefined;
  projectPath: string | undefined;
  /** Sends a widget's answer as a Cadencr-generated prompt with this identity. */
  sendUiSubmission: (text: string, messageUuid: string) => Promise<void>;
}

/**
 * The conversation's actions for its `cadencr-ui` widgets. The send handler
 * is read at call time, so the value only changes with the conversation or
 * once its working directory resolves, never on a stream delta.
 */
export function useConversationUiActionsValue({
  wsSessionId,
  featureId,
  projectPath,
  sendUiSubmission,
}: ConversationUiActionsInputs): ConversationUiActions {
  const sendRef = useLatestRef(sendUiSubmission);
  const openInEditor = useOpenDiffInEditor();
  return useMemo<ConversationUiActions>(() => {
    const scope = wsSessionId ?? null;
    return {
      scope,
      workspaceRoot: projectPath,
      // Settles once the answer is in the transcript, so the widget goes
      // from "sending" to locked on it with nothing in between.
      submitForm: async (submission) => {
        const text = buildUiSubmissionText(submission);
        if (text === null) {
          throw new Error(
            translateUi(
              "conversation.stream.generativeUi.stateTooLarge",
              "The answer is too large to send.",
            ),
          );
        }
        const messageUuid = await uiSubmissionMessageUuid(
          submission.widget,
          nextSubmissionAttempt(scope, submission.widget),
        );
        // Listening before the send, so a fast echo is not missed; the clock
        // only starts once the prompt left (a session still starting holds it).
        const echo = waitForWidgetSubmission(scope, submission.widget, messageUuid);
        try {
          await sendRef.current(text, messageUuid);
        } catch (error) {
          echo.cancel();
          throw error;
        }
        echo.startTimeout(
          ECHO_TIMEOUT_MS,
          translateUi(
            "conversation.stream.generativeUi.notConfirmed",
            "CadencR did not confirm these answers. Send them again.",
          ),
        );
        await echo.promise;
      },
      openFile: openInEditor ?? null,
      runInTerminal:
        featureId === undefined
          ? null
          : (command, execute) => {
              useTerminalStore
                .getState()
                .sendToTerminal(featureId, execute ? `${command}\n` : command);
              activateBuiltinFeatureTab(featureId, "terminal");
              trackPane(featureId, "terminal");
            },
    };
  }, [featureId, openInEditor, projectPath, sendRef, wsSessionId]);
}
