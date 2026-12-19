import { CircleAlertIcon, CircleCheckIcon, ClockIcon, MessageSquareReplyIcon } from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { Markdown } from "@/components/Markdown";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/**
 * A turn end relayed to the conversation that waited for it: a divider
 * naming who answered and how, then the answer.
 */
export const SessionReplyCard = memo(function SessionReplyCard({
  subject,
  responder,
  outcome,
  isFailed,
  isWaiting = false,
  body,
}: {
  subject: string;
  /** The answering conversation: a link to it when it can be opened. */
  responder: ReactNode;
  outcome: string;
  isFailed: boolean;
  /** A partial update: the answer is not final, so no success mark. */
  isWaiting?: boolean;
  body: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const StatusIcon = isFailed ? CircleAlertIcon : isWaiting ? ClockIcon : CircleCheckIcon;
  return (
    <div
      data-reply-status={isFailed ? "failed" : isWaiting ? "waiting" : "completed"}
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
          <StatusIcon
            className={cn(
              "size-3",
              isFailed && "text-destructive/80",
              !isFailed && !isWaiting && "text-emerald-500/80",
            )}
            aria-hidden="true"
          />
        </div>
        <span className="h-px flex-1 bg-border/70" aria-hidden="true" />
      </div>
      <div className="w-full rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground shadow-sm">
        <Markdown content={body} className="session-reply-markdown" />
      </div>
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
