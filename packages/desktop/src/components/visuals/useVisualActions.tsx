import { useCallback, useMemo, type ReactElement } from "react";
import { toast } from "sonner";
import { z } from "zod";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import { UiSubmissionStatus } from "@/components/generative-ui/UiActionPanels";
import { useSubmitPhase } from "@/components/generative-ui/useSubmitPhase";
import {
  openWorkspaceFile,
  toastInvalidAction,
  toastUnavailable,
} from "@/components/generative-ui/widget-actions";
import type { VisualAction } from "@/components/visuals/VisualFrame";
import { submitParams } from "@/lib/generative-ui/catalog-actions";
import { cloneRecord } from "@/lib/generative-ui/json-safety";
import {
  lockingSubmission,
  useWidgetSubmission,
  widgetHash,
} from "@/lib/generative-ui/ui-state-store";
import { useUiTranslation } from "@/lib/i18n/ui";

/** `window.cadencr.submit(values, button?)`: a widget's `submit` plus the values it sends. */
const visualSubmitParams = submitParams.extend({
  values: z.record(z.string(), z.unknown()).optional(),
});

/**
 * The host half of a `cadencr-html` visual's return bridge, on the same path
 * as a `cadencr-ui` widget: `submit` sends the values to the agent at once
 * (the transcript hides the message) and the visual answers only once; a
 * file opens only inside the conversation's workspace.
 */
export function useVisualActions(
  code: string,
  actions: ConversationUiActions | null,
): {
  onAction: (action: VisualAction) => void;
  panel: ReactElement;
} {
  const { t } = useUiTranslation();
  const hash = useMemo(() => widgetHash(`cadencr-html\n${code}`), [code]);
  const submission = useWidgetSubmission(actions?.scope ?? null, hash);
  const send = useSubmitPhase(submission);
  const { run, isBusy } = send;

  const submit = useCallback(
    (live: ConversationUiActions, params: unknown) => {
      if (lockingSubmission(submission) || isBusy()) {
        toast.info(
          t(
            "conversation.stream.generativeUi.alreadySent",
            "These answers were already sent to the agent.",
          ),
        );
        return;
      }
      const parsed = visualSubmitParams.safeParse(params);
      if (!parsed.success) return toastInvalidAction(t);
      run(
        () =>
          live.submitForm({
            widget: hash,
            button: parsed.data.button ?? null,
            state: cloneRecord(parsed.data.values ?? {}),
          }),
        t("common.unknownError", "Unknown error"),
      );
    },
    [hash, isBusy, run, submission, t],
  );

  const onAction = useCallback(
    (action: VisualAction) => {
      if (actions === null) return toastUnavailable(t);
      if (action.name === "openFile") openWorkspaceFile(actions, action.params, t);
      else submit(actions, action.params);
    },
    [actions, submit, t],
  );

  const panel = (
    <UiSubmissionStatus sending={send.sending} submission={submission} error={send.error} />
  );
  return { onAction, panel };
}
