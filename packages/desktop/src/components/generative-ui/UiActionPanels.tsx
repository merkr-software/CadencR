import type { ReactElement } from "react";
import { CheckIcon, Loader2Icon, TerminalSquareIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { lockingSubmission, type WidgetSubmission } from "@/lib/generative-ui/ui-state-store";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatStreamTimestamp } from "@/lib/date-utils";

function StatusLine({
  icon,
  tone,
  children,
}: {
  icon: ReactElement;
  tone: "muted" | "error";
  children: string;
}): ReactElement {
  return (
    <p
      role="status"
      className={`mt-2 flex items-center gap-1.5 text-xs ${tone === "error" ? "text-destructive" : "text-muted-foreground"}`}
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * One line under a widget about its answer: on its way, sent (the widget
 * stays locked on the values it sent), or not delivered or not confirmed
 * (it unlocked, so the user can press submit again). The answer itself is no transcript
 * message: this line and the locked widget are its record.
 */
export function UiSubmissionStatus({
  sending,
  submission,
  error,
}: {
  sending: boolean;
  submission: WidgetSubmission | null;
  error: string | null;
}): ReactElement | null {
  const { t } = useUiTranslation();
  // An answer that went out after all (a late echo) outranks the send's error.
  if (error !== null && lockingSubmission(submission) === null) {
    return (
      <StatusLine
        tone="error"
        icon={<TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />}
      >
        {t("conversation.stream.generativeUi.submitFailed", "Not sent: {{error}}", { error })}
      </StatusLine>
    );
  }
  if (sending || submission?.delivery === "sending") {
    return (
      <StatusLine
        tone="muted"
        icon={<Loader2Icon className="size-3.5 shrink-0 animate-spin" aria-hidden />}
      >
        {t("conversation.stream.generativeUi.sending", "Sending…")}
      </StatusLine>
    );
  }
  if (submission?.delivery === "unknown") {
    return (
      <StatusLine
        tone="error"
        icon={<TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />}
      >
        {t(
          "conversation.stream.generativeUi.notConfirmed",
          "CadencR did not confirm these answers. Send them again.",
        )}
      </StatusLine>
    );
  }
  if (submission?.delivery === "failed") {
    return (
      <StatusLine
        tone="error"
        icon={<TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />}
      >
        {t(
          "conversation.stream.generativeUi.notDelivered",
          "The agent did not receive these answers. Send them again.",
        )}
      </StatusLine>
    );
  }
  if (!submission) return null;
  return (
    <StatusLine
      tone="muted"
      icon={<CheckIcon className="size-3.5 shrink-0 text-[var(--acc-green)]" aria-hidden />}
    >
      {submission.sentAt === null
        ? t("conversation.stream.generativeUi.sent", "Sent to the agent")
        : t("conversation.stream.generativeUi.sentAt", "Sent to the agent at {{time}}", {
            time: formatStreamTimestamp(submission.sentAt),
          })}
    </StatusLine>
  );
}

/**
 * Every terminal command from a widget asks first, showing the command
 * verbatim. "Paste" leaves it at the prompt; "Run" adds the newline.
 */
export function UiTerminalConfirmDialog({
  command,
  onConfirm,
  onCancel,
}: {
  command: string | null;
  onConfirm: (command: string, execute: boolean) => void;
  onCancel: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Dialog open={command !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TerminalSquareIcon className="size-4" aria-hidden />
            {t("conversation.stream.generativeUi.terminalTitle", "Run this command?")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "conversation.stream.generativeUi.terminalDescription",
              "The agent's interactive UI wants to send this command to the terminal. It runs with your permissions: read it before running it.",
            )}
          </DialogDescription>
        </DialogHeader>
        <pre className="max-h-64 overflow-auto rounded-md bg-[var(--code-bg)] p-3 font-mono text-xs whitespace-pre-wrap break-all text-[var(--code-fg)]">
          {command}
        </pre>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button variant="outline" onClick={() => command !== null && onConfirm(command, false)}>
            {t("conversation.stream.generativeUi.terminalPaste", "Paste only")}
          </Button>
          <Button onClick={() => command !== null && onConfirm(command, true)}>
            {t("conversation.stream.generativeUi.terminalRun", "Run in terminal")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
