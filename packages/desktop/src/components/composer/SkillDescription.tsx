import { useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/**
 * The skill's description: its one-line gist, then the full text folded to two
 * lines. The fold only offers itself when the text actually overflows.
 */
export function SkillDescription({
  gist,
  details,
}: {
  gist: string;
  details: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || expanded) return undefined;
    const measure = (): void => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [details, expanded]);
  return (
    <div className="flex flex-col items-start gap-0.5 pl-6">
      <p
        ref={ref}
        id={id}
        className={cn(
          "max-w-[80ch] text-xs leading-[1.6] text-muted-foreground",
          !expanded && "line-clamp-2",
        )}
      >
        <span className="font-medium text-foreground/90">{asSentence(gist)}</span> {details}
      </p>
      {(overflows || expanded) && (
        <button
          type="button"
          className="rounded-sm text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-[var(--ring)]"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded
            ? t("conversation.composer.virtualSkillWizard.showLess", "Show less")
            : t(
                "conversation.composer.virtualSkillWizard.showFullDescription",
                "Show full description",
              )}
        </button>
      )}
    </div>
  );
}

/** The skill's one-line description, punctuated to lead a paragraph. */
function asSentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
