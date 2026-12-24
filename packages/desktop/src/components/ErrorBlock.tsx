import { useUiTranslation } from "@/lib/i18n/ui";
/**
 * Inline error message rendered in the agent conversation stream.
 *
 * Surfaces backend `session.error` envelopes (any provider) as a distinct
 * block — separate from plain text + `isError` flag — so the user can clearly
 * tell apart a real error from agent output. Provider-neutral: every error
 * that flows through the conversation goes through this component.
 *
 * One compact row: what the provider said, then what to do next (Continue,
 * Switch model) on the turn that just ended. The raw text and its code are
 * offered only when they hold more than the row shows.
 */
import { memo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangleIcon, ChevronDown, Play, Repeat, Settings } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { useIsLatestBlock } from "@/hooks/useIsLatestBlock";
import {
  CONTINUE_PROMPT,
  presentAgentError,
  type AgentErrorAction,
} from "@/lib/agent-error-presentation";
import { cn } from "@/lib/utils";
import { transcriptErrorDisplayText } from "@/lib/client-transcript-errors";
import { useAgentSessionContext } from "./agent-session/agent-session-context";

interface ErrorBlockProps {
  content: string;
  /** Optional machine-readable code from the backend (e.g. "SDK_ERROR"). */
  code?: string;
  /** Block id, to offer recovery only on the turn that just ended. */
  blockId?: string;
}

export const ErrorBlock = memo(function ErrorBlock({ content, code, blockId }: ErrorBlockProps) {
  // A failed hidden tool (no block of its own) is not a turn-ending error:
  // show its message as is.
  if (!blockId) return <InlineError content={content} code={code} />;
  return <TurnError content={content} code={code} blockId={blockId} />;
});

function InlineError({ content, code }: ErrorBlockProps) {
  const { t } = useUiTranslation();
  const displayText = transcriptErrorDisplayText(content, code, t);
  return (
    <div
      role="alert"
      data-season-surface="error"
      className="my-1 flex gap-2 rounded-md border border-[var(--acc-red)]/40 bg-[var(--acc-red)]/8 px-3 py-2 text-xs"
    >
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-red)]" />
      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground/90">
        {displayText}
      </p>
      <CopyButton
        text={displayText}
        label={t("conversation.stream.errorBlock.copyError", "Copy error")}
        className="h-fit self-start p-1"
      />
    </div>
  );
}

function TurnError({ content, code, blockId }: ErrorBlockProps & { blockId: string }) {
  const { t } = useUiTranslation();
  const raw = transcriptErrorDisplayText(content, code, t);
  const { title, cause, hint, actions } = presentAgentError(code, raw, t);
  const { wsSessionId } = useAgentSessionContext();
  const isLatest = useIsLatestBlock(wsSessionId, blockId);
  const [open, setOpen] = useState(false);
  const hasMore = raw !== title && raw !== cause;
  const detailsLabel = t("conversation.stream.errorBlock.details", "Details");
  return (
    <div
      role="alert"
      data-season-surface="error"
      className="my-1 rounded-md border border-[var(--acc-red)]/40 bg-[var(--acc-red)]/8 text-xs"
    >
      {/* Wraps when the pane is too narrow for the message beside its actions. */}
      <div className="flex flex-wrap items-start justify-end gap-x-2 py-1 pr-1.5 pl-3">
        <AlertTriangleIcon
          className="mt-[calc((var(--composer-instrument-size)-0.875rem)/2)] size-3.5 shrink-0 text-[var(--acc-red)]"
          aria-hidden
        />
        <div className="min-w-0 flex-1 basis-52 whitespace-pre-wrap break-words py-[calc((var(--composer-instrument-size)-1.25rem)/2)]">
          <p className="text-[13px] leading-5 text-foreground">{title}</p>
          {hint && <p className="text-muted-foreground">{hint}</p>}
          {cause && (
            <p className="mt-0.5 font-mono text-[11px] leading-4 text-foreground/80">{cause}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isLatest && <RecoveryActions actions={actions} />}
          <CopyButton
            text={raw}
            label={t("conversation.stream.errorBlock.copyError", "Copy error")}
            className="composer-instrument composer-instrument-icon"
          />
          {hasMore && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={detailsLabel}
              title={detailsLabel}
              onClick={() => setOpen((value) => !value)}
              className="composer-instrument composer-instrument-icon text-muted-foreground"
            >
              <ChevronDown
                className={cn("size-3.5 transition-transform", open && "rotate-180")}
                aria-hidden
              />
            </button>
          )}
        </div>
      </div>
      {open && hasMore && (
        <p className="border-t border-[var(--acc-red)]/20 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
          {code ? `${code}\n${raw}` : raw}
        </p>
      )}
    </div>
  );
}

/** What gets the conversation going again, on the turn that just ended. */
function RecoveryActions({ actions }: { actions: readonly AgentErrorAction[] }) {
  const { t } = useUiTranslation();
  const { sendPrompt, openModelPicker } = useAgentSessionContext();
  return (
    <>
      {actions.includes("switchModel") && (
        <button
          type="button"
          className="composer-instrument gap-1.5 text-foreground"
          onClick={openModelPicker}
        >
          <Repeat className="size-3" aria-hidden />
          {t("conversation.stream.errorBlock.switchModel", "Switch model")}
        </button>
      )}
      {actions.includes("openSettings") && (
        <Link to="/settings" className="composer-instrument gap-1.5 text-foreground">
          <Settings className="size-3" aria-hidden />
          {t("conversation.stream.errorBlock.openSettings", "Open Settings")}
        </Link>
      )}
      {actions.includes("continue") && (
        <button
          type="button"
          className="composer-instrument gap-1.5 bg-muted/60 text-foreground"
          onClick={() => sendPrompt(CONTINUE_PROMPT)}
        >
          <Play className="size-3" aria-hidden />
          {t("common.continue", "Continue")}
        </button>
      )}
    </>
  );
}
