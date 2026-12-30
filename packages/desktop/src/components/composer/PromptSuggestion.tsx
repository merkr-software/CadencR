import type { ReactElement } from "react";
import { KbdShortcut } from "@/components/KbdShortcut";
import { useShowsKeyboardHints } from "@/hooks/useShowsKeyboardHints";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { PromptSuggestion } from "./usePromptSuggestion";

const TAB_KEYS = ["tab"];

/**
 * Accepts the suggestion shown in place of the placeholder. It cites Tab, which
 * does the same from the editor, and reads "Use" where a finger has no such key.
 * One editor line tall, so its arrival moves nothing.
 */
export function PromptSuggestionButton({
  suggestion,
}: {
  suggestion: PromptSuggestion | null;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const citesKeys = useShowsKeyboardHints();
  if (!suggestion) return null;
  const label = t("conversation.composer.promptSuggestion.accept", "Use the suggested message");
  return (
    <button
      type="button"
      data-prompt-suggestion-accept
      onClick={suggestion.accept}
      aria-label={label}
      title={label}
      className="flex h-(--composer-line) shrink-0 items-center rounded-md px-1 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground pointer-coarse:hit-area pointer-coarse:bg-foreground/8 pointer-coarse:px-2.5 pointer-coarse:text-foreground"
    >
      {citesKeys ? (
        <KbdShortcut keys={TAB_KEYS} variant="hint" />
      ) : (
        <span className="text-xs font-medium">
          {t("conversation.composer.promptSuggestion.use", "Use")}
        </span>
      )}
    </button>
  );
}

/**
 * What a screen reader hears when a suggestion arrives, and again on focusing
 * the prompt it describes. Always mounted: a live region is announced for what
 * changes inside it. Silent (`announces`) in a pane that is not in use.
 */
export function PromptSuggestionStatus({
  id,
  suggestion,
  announces,
}: {
  id: string;
  suggestion: PromptSuggestion | null;
  announces: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const citesKeys = useShowsKeyboardHints();
  const message = suggestion
    ? citesKeys
      ? t(
          "conversation.composer.promptSuggestion.announceTab",
          "Suggested message: {{text}}. Press Tab in the prompt to use it.",
          { text: suggestion.text },
        )
      : t(
          "conversation.composer.promptSuggestion.announceButton",
          "Suggested message: {{text}}. The button after the prompt uses it.",
          { text: suggestion.text },
        )
    : null;
  return (
    <span id={id} aria-live={announces ? "polite" : "off"} aria-atomic className="sr-only">
      {message}
    </span>
  );
}
