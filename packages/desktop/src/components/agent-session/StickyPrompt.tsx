import { memo, type ReactElement } from "react";
import { ArrowUpIcon } from "lucide-react";
import { PromptInlineText } from "@/components/prompt-editor/reference";
import { usePromptCommandMatcher } from "@/hooks/usePromptCommandMatcher";
import { useUiTranslation } from "@/lib/i18n/ui";
import { promptPlainText } from "@/lib/prompt-plain-text";
import type { UserMessageMark } from "@/lib/agent-message-navigator";
import { cn } from "@/lib/utils";
import { useAgentSessionContext } from "./agent-session-context";

/** Longest prompt text carried into the hover title. */
const TITLE_MAX_CHARS = 240;

interface StickyPromptProps {
  mark: UserMessageMark;
  index: number;
  onJump: (index: number) => void;
}

/**
 * While a reply is read past its prompt, a one-line reminder of that prompt at
 * the top of the transcript, where its bubble went: right-aligned on the
 * reading column like the bubble, in its tint. A click scrolls back to the
 * prompt. Shown by `MessageNavigator` (Settings → Appearance → Sticky prompt).
 */
export const StickyPrompt = memo(function StickyPrompt({
  mark,
  index,
  onJump,
}: StickyPromptProps): ReactElement {
  const { t } = useUiTranslation();
  const { wsSessionId, projectName: currentProject } = useAgentSessionContext();
  const isCommand = usePromptCommandMatcher(wsSessionId);
  // A prompt of images or files alone has no text to recall.
  const text =
    mark.text || t("conversation.stream.stickyPrompt.attachmentsOnly", "Message with attachments");
  const title = promptPlainText(text, { currentProject, maxChars: TITLE_MAX_CHARS });
  return (
    // Mirrors the reading column (stream-column.css): the chip lines up with
    // the bubbles' right edge. Only the chip takes the pointer.
    <div className="stream-sticky-prompt" data-testid="sticky-prompt">
      <div className="stream-column-track flex justify-end">
        <button
          type="button"
          // A new prompt replaces the old one: replay the entrance.
          key={mark.key}
          onClick={() => onJump(index)}
          title={title}
          aria-label={t(
            "conversation.stream.stickyPrompt.scrollToPrompt",
            "Scroll to your message: {{preview}}",
            { preview: title },
          )}
          className={cn(
            // A 44px target in the phone layout (`hit-area`, which an `overflow-hidden` would clip).
            "group/sticky pointer-events-auto relative flex max-w-[80%] min-w-0 items-center gap-1.5 phone:hit-area",
            "rounded-md border border-primary/30 bg-popover px-2.5 py-0.5 text-xs leading-5 text-foreground/85 shadow-md",
            "transition-colors hover:border-primary/50 hover:text-foreground",
            "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
            "animate-in fade-in-0 slide-in-from-top-1 duration-150 ease-out",
          )}
        >
          {/* The user bubble's own wash, over an opaque base so the text under it never shows through. */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[inherit] bg-primary/10"
          />
          <ArrowUpIcon
            aria-hidden
            className="relative size-3 shrink-0 text-primary/80 transition-transform group-hover/sticky:-translate-y-px"
          />
          <span className="relative min-w-0 truncate">
            <PromptInlineText text={text} isCommand={isCommand} currentProject={currentProject} />
          </span>
        </button>
      </div>
    </div>
  );
});
