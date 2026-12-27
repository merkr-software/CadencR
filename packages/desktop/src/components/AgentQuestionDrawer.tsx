import { useUiTranslation } from "@/lib/i18n/ui";
import type { QuestionDraftIdentity } from "@/stores/question-drafts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/utils";
import { Loader2Icon, SendIcon } from "lucide-react";
import { GateStopButton } from "./GatePhoneActions";
import { AgentQuestionHeader } from "./agent-question/AgentQuestionHeader";
import { AgentQuestionOptionList } from "./agent-question/AgentQuestionOptionList";
import { useAgentQuestionForm } from "./agent-question/useAgentQuestionForm";
import { useAgentQuestionShortcuts } from "./agent-question/useAgentQuestionShortcuts";
import type { AgentQuestion, AgentQuestionAnswers } from "@/types/agent-question";

interface AgentQuestionDrawerProps {
  /** The questions to display */
  questions: AgentQuestion[];
  draftIdentity?: QuestionDraftIdentity;
  isSubmitting?: boolean;
  /** Called when the user submits their response */
  onSubmit: (response: AgentQuestionAnswers) => void;
  /** Called when the user closes the gate without answering it */
  onCancel?: () => void;
  /**
   * Folds the question away unanswered, the agent still waiting (phone
   * layout: "Later" replaces the close button, Escape does the same, and
   * stopping the agent asks first).
   */
  onLater?: () => void;
  /** Whether the drawer is visible */
  open: boolean;
  /** When true, uses tighter spacing for inline rendering inside AgentPromptBar */
  inline?: boolean;
  /** When true, disables keyboard shortcuts (e.g. when multiple agents have questions) */
  disableShortcuts?: boolean;
}

interface AgentQuestionContentProps {
  form: ReturnType<typeof useAgentQuestionForm>;
  inline?: boolean;
  onCancel?: () => void;
  /** Phone layout only (see `AgentQuestionDrawerProps.onLater`). */
  onLater?: () => void;
  questionCount: number;
  isSubmitting?: boolean;
  /**
   * The answer's field takes the keyboard as it appears. Not beside other
   * conversations: the user may be typing in one of them.
   */
  takesFocus: boolean;
}

/**
 * An option's preview, capped against the visible height (it shrinks with a
 * phone keyboard up) so a tall diagram scrolls in place rather than pushing
 * Submit below the fold.
 */
function QuestionPreview({ text }: { text: string }): React.ReactElement {
  return (
    <pre className="mb-2 max-h-[min(16rem,calc(var(--app-vh,100dvh)*0.3))] overflow-auto rounded-md bg-muted/60 px-3 py-2 font-mono text-[11px] leading-tight text-foreground">
      {text}
    </pre>
  );
}

function AgentQuestionContent({
  form,
  inline,
  onCancel,
  onLater,
  questionCount,
  isSubmitting,
  takesFocus,
}: AgentQuestionContentProps): React.ReactElement {
  const { t } = useUiTranslation();
  const currentQuestion = form.currentQuestion!;
  const { hasAnswer, isLastQuestion, hasOptions, selectedPreview } = form;
  // `break-words` is inherited: long paths in the question or an option wrap
  // instead of running under the composer's clip. The preview's `white-space:
  // pre` keeps the ASCII art unwrapped.
  return (
    <div
      className={cn(
        "agent-prompt-gate-panel bg-card break-words",
        inline ? "px-3 py-2" : "border-t border-border px-4 py-3",
      )}
    >
      {(questionCount > 1 || onCancel || onLater) && (
        <AgentQuestionHeader
          questionsLength={questionCount}
          currentIndex={form.currentIndex}
          canGoBack={form.canGoBack}
          canGoForward={form.canGoForward}
          onBack={form.handleBack}
          onForward={form.handleForward}
          onCancel={onLater ? undefined : onCancel}
          onLater={onLater}
        />
      )}
      <p className={cn("text-sm font-medium text-foreground", inline ? "mb-2" : "mb-3")}>
        {currentQuestion.question}
      </p>
      {/* Keyed so each option's diagram opens scrolled to its top-left. */}
      {selectedPreview && <QuestionPreview key={selectedPreview} text={selectedPreview} />}
      {hasOptions && (
        <AgentQuestionOptionList
          options={currentQuestion.options!}
          selectedOptions={form.selectedOptions}
          highlightedIndex={form.highlightedIndex}
          showOther={form.showOther}
          freeTextFocused={form.freeTextFocused}
          onOptionToggle={form.handleOptionToggle}
          onOtherToggle={form.handleOtherToggle}
        />
      )}
      {form.showFreeText && (
        <div className="mb-2 flex items-center gap-2">
          <Input
            value={form.freeText}
            onChange={(event) => form.setFreeText(event.target.value)}
            onFocus={() => form.setFreeTextFocused(true)}
            onBlur={() => form.setFreeTextFocused(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                form.handleFreeTextSubmit();
            }}
            placeholder={t(
              "conversation.composer.agentQuestionDrawer.typeYourAnswer",
              "Type your answer...",
            )}
            className={cn(
              "text-sm",
              inline &&
                "h-8 border-border/50 bg-muted/40 shadow-none focus-visible:ring-1 focus-visible:ring-ring/40",
            )}
            autoFocus={takesFocus}
          />
        </div>
      )}
      <div className={cn("flex justify-end", onLater && "items-center justify-between")}>
        {onLater && onCancel && <GateStopButton onStop={onCancel} disabled={isSubmitting} />}
        <Button
          size="sm"
          disabled={!hasAnswer}
          onClick={form.handleNext}
          className={onLater ? "h-11 px-4" : undefined}
        >
          {isSubmitting ? (
            <Loader2Icon className="mr-1.5 size-3 animate-spin" />
          ) : (
            <SendIcon className="mr-1.5 size-3" />
          )}
          {isSubmitting
            ? t("conversation.composer.agentQuestionDrawer.submitting", "Submitting…")
            : isLastQuestion
              ? t("conversation.composer.agentQuestionDrawer.submit", "Submit")
              : t("conversation.composer.agentQuestionDrawer.next", "Next")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Bottom drawer that pushes content up, displaying dynamic forms
 * for AskUserQuestion tool calls from the Claude CLI.
 */
export function AgentQuestionDrawer({
  questions,
  onSubmit,
  onCancel,
  onLater,
  open,
  inline,
  disableShortcuts,
  draftIdentity,
  isSubmitting,
}: AgentQuestionDrawerProps) {
  const form = useAgentQuestionForm({ questions, onSubmit, draftIdentity });
  const phoneLater = useIsMobile() ? onLater : undefined;

  useAgentQuestionShortcuts({
    open: open && !isSubmitting,
    disableShortcuts,
    // On phone, Escape puts the question off like "Later": it never stops the agent.
    onCancel: phoneLater ?? onCancel,
    currentQuestion: form.currentQuestion,
    showOther: form.showOther,
    freeTextFocused: form.freeTextFocused,
    canGoBack: form.canGoBack,
    canGoForward: form.canGoForward,
    otherShortcutIndex: form.otherShortcutIndex,
    handleOptionToggle: form.handleOptionToggle,
    handleOtherToggle: form.handleOtherToggle,
    handleNext: form.handleNext,
    handleBack: form.handleBack,
    handleForward: form.handleForward,
    flashHighlight: form.flashHighlight,
  });

  if (!open || !form.currentQuestion) {
    return null;
  }

  // A fieldset defaults to `min-inline-size: min-content`, so a wide ASCII
  // preview stretched the whole form past the composer, whose
  // `overflow-x-hidden` then clipped the right-aligned Submit and dismiss
  // buttons out of reach. `min-w-0` keeps the form at the composer's width and lets the
  // preview scroll inside its own box instead.
  return (
    <fieldset disabled={isSubmitting} aria-busy={isSubmitting} className="min-w-0">
      <AgentQuestionContent
        isSubmitting={isSubmitting}
        form={form}
        inline={inline}
        onCancel={onCancel}
        onLater={phoneLater}
        questionCount={questions.length}
        takesFocus={!disableShortcuts}
      />
    </fieldset>
  );
}
