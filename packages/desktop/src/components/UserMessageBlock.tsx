import { useUiTranslation } from "@/lib/i18n/ui";
import { PaperclipIcon } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import { Markdown } from "@/components/Markdown";
import { UserMessageImages } from "@/components/UserMessageImages";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { usePromptCommandMatcher } from "@/hooks/usePromptCommandMatcher";
import { copyPromptReferences } from "@/lib/selection-to-markdown";
import { cn } from "@/lib/utils";
import { parseUserMessageContent, type ParsedPromptAttachment } from "@/types/agent-types";
import type { PromptDeliveryState } from "@/types/agent";

interface UserMessageBlockProps {
  content: string;
  deliveryState?: PromptDeliveryState;
  /** Who sent the message when it is not the person: a tab on the bubble's top edge. */
  senderTab?: ReactNode;
  /**
   * On-hover action row (Copy / Fork / Rewind) rendered under the bubble.
   * Receives the bubble so actions can serialize the rendered message.
   */
  renderActions?: (bubbleRef: RefObject<HTMLDivElement | null>) => ReactNode;
}

/** A word that could be a command: without one, the command list changes nothing. */
const COMMAND_LIKE = /(?:^|\s)[/$]\S/;

const DELIVERY_BUBBLE_STYLES: Record<PromptDeliveryState, string> = {
  pending_agent: "border-amber-500/50 bg-amber-500/10",
  received_agent: "border-primary/30 bg-primary/10",
  delivery_unknown: "border-border bg-muted/40",
  delivery_failed: "border-destructive/50 bg-destructive/10",
};

export function UserMessageBlock({
  content,
  deliveryState,
  senderTab,
  renderActions,
}: UserMessageBlockProps): ReactElement {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const { wsSessionId, projectName } = useAgentSessionContext();
  const isCommand = usePromptCommandMatcher(wsSessionId);
  // A selection may start outside the bubble, so the document listens. Adding
  // the same listener again does nothing: one serves every bubble, for good.
  useEffect(() => document.addEventListener("copy", copyPromptReferences), []);
  const {
    text: textContent,
    images,
    attachments,
  } = useMemo(() => parseUserMessageContent(content), [content]);
  const surface = deliveryState
    ? DELIVERY_BUBBLE_STYLES[deliveryState]
    : "border-primary/30 bg-primary/10";

  return (
    <div className="group/usermsg relative flex flex-col items-end">
      {/*
        A sender tab sits on the bubble's top-right edge in the bubble's own
        border and tint, their right sides running on as one; the bubble
        stretches to at least the tab's width.
      */}
      <div className="flex w-fit max-w-[80%] min-w-0 flex-col items-end">
        {senderTab && (
          <div
            data-testid="user-message-sender-tab"
            className={cn(
              "min-w-0 max-w-full rounded-t-md border border-b-0 px-2 py-1 transition-colors duration-500 ease-[var(--ease-fluid)]",
              surface,
            )}
          >
            {senderTab}
          </div>
        )}
        <div
          ref={bubbleRef}
          data-testid="user-message-bubble"
          data-season-surface="user-bubble"
          data-prompt-delivery-state={deliveryState}
          className={cn(
            "self-stretch rounded-md border px-3 py-1.5 text-sm transition-colors duration-500 ease-[var(--ease-fluid)]",
            surface,
            senderTab && "rounded-tr-none",
          )}
        >
          <Markdown
            content={textContent}
            className="user-message-markdown"
            isPrompt
            // Each only where it changes the drawing: a new one parses the message again.
            isCommand={COMMAND_LIKE.test(textContent) ? isCommand : undefined}
            currentProject={textContent.includes("[@@") ? projectName : undefined}
          />
          {images.length > 0 && <UserMessageImages images={images} />}
          {attachments.length > 0 && <AttachmentFileList attachments={attachments} />}
        </div>
      </div>
      <DeliveryNotice state={deliveryState} />
      {renderActions?.(bubbleRef)}
    </div>
  );
}

/** What is known of the message's delivery, when it is worth saying. */
function DeliveryNotice({ state }: { state: PromptDeliveryState | undefined }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      {/*
        Collapse the pending-receipt row on exit so the surrounding stream
        slides up smoothly instead of jumping when the agent acknowledges the
        message. CollapsibleSection honours the global `data-animations` kill-
        switch, so it unmounts instantly when Fluid animations are off.
      */}
      <CollapsibleSection open={state === "pending_agent"}>
        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px]">
          <span
            className="size-1.5 animate-pulse rounded-full bg-amber-400/90"
            aria-hidden="true"
          />
          <span className="text-amber-300">
            {t(
              "conversation.stream.userMessageBlock.notReceivedByAgentYet",
              "Not received by agent yet…",
            )}
          </span>
        </div>
      </CollapsibleSection>
      {state === "delivery_unknown" && (
        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/70" aria-hidden="true" />
          <span>
            {t(
              "conversation.stream.userMessageBlock.agentReceiptCouldNotBeConfirmed",
              "Agent receipt could not be confirmed",
            )}
          </span>
        </div>
      )}
      {state === "delivery_failed" && (
        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-destructive">
          <span className="size-1.5 rounded-full bg-destructive/80" aria-hidden="true" />
          <span>
            {t(
              "conversation.stream.userMessageBlock.messageWasNotDeliveredToTheAgent",
              "Message was not delivered to the agent",
            )}
          </span>
        </div>
      )}
    </>
  );
}

function AttachmentFileList({
  attachments,
}: {
  attachments: ParsedPromptAttachment[];
}): ReactElement {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {attachments.map((attachment, index) => (
        <span
          key={`${attachment.fileName}:${attachment.mimeType}:${index}`}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-background/70 px-2 py-1 font-mono text-[11.5px] text-muted-foreground"
        >
          <PaperclipIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{attachment.fileName}</span>
        </span>
      ))}
    </div>
  );
}
