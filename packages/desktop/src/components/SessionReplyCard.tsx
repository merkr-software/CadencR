import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleStopIcon,
  ClockIcon,
  MessageSquareReplyIcon,
} from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { SessionReplyBody } from "@/components/SessionReplyBody";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { SessionReplyStatus } from "@/lib/session-reply";
import { cn } from "@/lib/utils";

/** Only a finished answer gets the success mark: `waiting` is a partial update. */
const STATUS_ICONS: Record<SessionReplyStatus, { icon: typeof ClockIcon; tone?: string }> = {
  completed: { icon: CircleCheckIcon, tone: "text-emerald-500/80" },
  waiting: { icon: ClockIcon },
  failed: { icon: CircleAlertIcon, tone: "text-destructive/80" },
  stopped: { icon: CircleStopIcon },
};

/** How the answering turn ended, as the card says it. */
export function sessionReplyOutcome(status: SessionReplyStatus, t: UiTranslator): string {
  switch (status) {
    case "failed":
      return t("conversation.stream.sessionReplyBlock.failed", "failed");
    case "stopped":
      return t("conversation.stream.sessionReplyBlock.stopped", "stopped");
    case "waiting":
      return t("conversation.stream.sessionReplyBlock.replied", "replied");
    case "completed":
      return t("conversation.stream.sessionReplyBlock.completed", "completed");
  }
}

/**
 * A turn end relayed to the conversation that waited for it: a divider
 * naming who answered and how, then the answer, folded when it is long.
 */
export const SessionReplyCard = memo(function SessionReplyCard({
  subject,
  responder,
  outcome,
  status,
  body,
}: {
  subject: string;
  /** The answering conversation: a link to it when it can be opened. */
  responder: ReactNode;
  outcome: string;
  status: SessionReplyStatus;
  body: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const { icon: StatusIcon, tone } = STATUS_ICONS[status];
  return (
    <div
      data-reply-status={status}
      className="mx-auto my-2 flex w-full max-w-[85%] flex-col items-center gap-1.5"
    >
      <div
        className="flex w-full items-center gap-3"
        aria-label={t(
          "conversation.stream.sessionReplyBlock.subjectOutcome",
          "{{subject}} {{outcome}}",
          { subject, outcome },
        )}
      >
        <span className="h-px flex-1 bg-border/70" aria-hidden="true" />
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <MessageSquareReplyIcon className="size-3" aria-hidden="true" />
          <span>{subject}</span>
          {responder}
          <span>{outcome}</span>
          <StatusIcon className={cn("size-3", tone)} aria-hidden="true" />
        </div>
        <span className="h-px flex-1 bg-border/70" aria-hidden="true" />
      </div>
      <SessionReplyBody body={body} />
    </div>
  );
});

/** The answering conversation's name, as a link that opens it. */
export function SessionReplyResponderLink({
  label,
  title,
  onOpen,
}: {
  label: string;
  title: string;
  onOpen: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="rounded-sm text-foreground/75 underline decoration-muted-foreground/40 underline-offset-2 transition-colors hover:text-[var(--acc-cyan)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      title={title}
    >
      {label}
    </button>
  );
}
