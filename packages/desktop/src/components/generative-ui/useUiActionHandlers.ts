import type { StateStore } from "@json-render/core";
import { useCallback, useMemo, useState } from "react";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import type { UiInteractionMode } from "@/components/generative-ui/ui-interaction";
import { useSubmitPhase } from "@/components/generative-ui/useSubmitPhase";
import {
  openWorkspaceFile,
  toastInvalidAction,
  toastUnavailable,
} from "@/components/generative-ui/widget-actions";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  copyParams,
  sendToTerminalParams,
  submitParams,
} from "@/lib/generative-ui/catalog-actions";
import type { WidgetSubmission } from "@/lib/generative-ui/ui-state-store";
import type { UiSubmission } from "@/lib/generative-ui/ui-submission";
import { copyToClipboard } from "@/lib/clipboard";
import { useUiTranslation } from "@/lib/i18n/ui";

type Handler = (params: Record<string, unknown>) => Promise<void>;

interface HandlerInputs {
  /** `widgetHash()` of a settled widget; `null` while it streams. */
  widgetHash: string | null;
  /** Streaming, locked (its answer went out) or live, before a send in flight. */
  mode: UiInteractionMode;
  /** The widget's answer in the transcript, if any. */
  submission: WidgetSubmission | null;
  actions: ConversationUiActions | null;
  store: StateStore;
}

interface Latest extends HandlerInputs {
  t: ReturnType<typeof useUiTranslation>["t"];
}

interface HandlerEffects {
  submit: (actions: ConversationUiActions, submission: UiSubmission) => void;
  askCommand: (command: string) => void;
}

/**
 * The actions a widget's controls may run; see `useUiActionHandlers`.
 * `submit` and `sendToTerminal` need a live widget; `openFile` and `copy`
 * only read, so a sent widget keeps them.
 */
function createHandlers(
  latest: { current: Latest },
  effects: HandlerEffects,
): Record<string, Handler> {
  const ready = (): ConversationUiActions | null => {
    const { mode, actions, t } = latest.current;
    if (mode !== "live") return null;
    if (actions === null) toastUnavailable(t);
    return actions;
  };
  return {
    submit: async (params) => {
      const parsed = submitParams.safeParse(params);
      if (!parsed.success) return toastInvalidAction(latest.current.t);
      const { widgetHash, store } = latest.current;
      const actions = ready();
      if (!actions || widgetHash === null) return;
      effects.submit(actions, {
        widget: widgetHash,
        button: parsed.data.button ?? null,
        state: store.getSnapshot(),
      });
    },
    openFile: async (params) => {
      const { actions, mode, t } = latest.current;
      if (mode !== "streaming") openWorkspaceFile(actions, params, t);
    },
    sendToTerminal: async (params) => {
      const { t } = latest.current;
      const parsed = sendToTerminalParams.safeParse(params);
      if (!parsed.success) return toastInvalidAction(t);
      const actions = ready();
      if (!actions) return;
      if (actions.runInTerminal) effects.askCommand(parsed.data.command);
      else toastUnavailable(t);
    },
    copy: async (params) => {
      const { t } = latest.current;
      const parsed = copyParams.safeParse(params);
      if (!parsed.success) return toastInvalidAction(t);
      await copyToClipboard(
        parsed.data.text,
        t("conversation.stream.generativeUi.copied", "Copied to clipboard"),
      );
    },
  };
}

/**
 * The widget's action handlers for json-render's `ActionProvider`, which
 * reads them once at mount: they are created once and read the latest
 * inputs through a ref. Each one validates its params (the catalog's Zod
 * schemas) first. `submit` sends at once and locks
 * the widget from the press (`submitForm` settles once the answer is in the
 * transcript, which then keeps it locked); a terminal command waits in
 * `command` until the user confirms it.
 */
export function useUiActionHandlers(inputs: HandlerInputs) {
  const { t } = useUiTranslation();
  const send = useSubmitPhase(inputs.submission);
  const [command, setCommand] = useState<string | null>(null);
  const mode: UiInteractionMode = inputs.mode === "live" && send.held ? "locked" : inputs.mode;
  const latest = useLatestRef<Latest>({ ...inputs, mode, t });
  const { run } = send;

  const handlers = useMemo(
    () =>
      createHandlers(latest, {
        submit: (actions, submission) =>
          run(
            () => actions.submitForm(submission),
            latest.current.t("common.unknownError", "Unknown error"),
          ),
        askCommand: setCommand,
      }),
    [latest, run],
  );

  const confirmCommand = useCallback((pending: string, execute: boolean) => {
    latest.current.actions?.runInTerminal?.(pending, execute);
    setCommand(null);
  }, []);
  const cancelCommand = useCallback(() => setCommand(null), []);

  return {
    handlers,
    mode,
    sending: send.sending,
    submitError: send.error,
    command,
    confirmCommand,
    cancelCommand,
  };
}
