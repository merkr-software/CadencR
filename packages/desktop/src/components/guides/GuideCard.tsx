import {
  useId,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { XIcon } from "lucide-react";
import { KbdShortcut } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import type { GuideIllustrationId } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import { GuideIllustration } from "./illustrations/GuideIllustration";

export interface GuideCardProps {
  illustration: GuideIllustrationId;
  title: string;
  body: string;
  shortcut?: ShortcutId;
  /** Where the guide stands in a tour of several. */
  tourProgress?: string;
  /** On the last step: goes on to the next guide of the tour. */
  nextGuide?: ReactNode;
  /** Zero-based. */
  step: number;
  stepCount: number;
  /** Whether the focus is inside: the card then owns a bare Escape. */
  isFocusWithin: boolean;
  primaryRef?: Ref<HTMLButtonElement>;
  onBack: () => void;
  /** Next step, or the end of the guide on the last one. */
  onNext: () => void;
  onClose: () => void;
  /** Offered only when the guide opened by itself. */
  onDisable?: () => void;
  onFocus?: (event: FocusEvent<HTMLDivElement>) => void;
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void;
}

/** One step of a guide: a drawing, what it explains, and where to go next. */
export function GuideCard(props: GuideCardProps): ReactElement {
  const { illustration, title, body, shortcut, isFocusWithin, onClose, onFocus, onBlur } = props;
  const { t } = useUiTranslation();
  const titleId = useId();
  const bodyId = useId();
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape") return;
    // The app's own Escape (stop the agent, leave settings) is not meant here.
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // `hasOpenOverlay()` counts a dialog with no `data-state` as owning the
      // bare keys: a guide only does so while the focus is in it.
      data-state={isFocusWithin ? "open" : "guide"}
      data-slot="guide-card"
      onKeyDown={handleKeyDown}
      onFocus={onFocus}
      onBlur={onBlur}
      className="flex max-h-(--radix-popper-available-height) w-80 flex-col overflow-y-auto rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <div className="shrink-0 overflow-hidden rounded-t-[inherit] border-b border-border">
        <GuideIllustration id={illustration} />
      </div>
      <div className="flex flex-col gap-1.5 px-4 pt-3 pb-4">
        {props.tourProgress && (
          <p className="text-xs font-medium text-primary tabular-nums">{props.tourProgress}</p>
        )}
        <div className="flex items-start gap-2">
          <h2 id={titleId} className="min-w-0 flex-1 text-sm font-semibold">
            {title}
          </h2>
          {/* Beside the title: over the drawing it would hide a part of it. */}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label={t("guides.card.close", "Close guide")}
            className="-mt-0.5 -mr-1.5 text-muted-foreground"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
        <p id={bodyId} className="text-[13px] leading-relaxed text-muted-foreground">
          {body}
        </p>
        {shortcut && <GuideShortcut id={shortcut} />}
        <GuideCardFooter {...props} />
      </div>
    </div>
  );
}

function GuideShortcut({ id }: { id: ShortcutId }): ReactElement {
  const keys = useShortcutKeys(id);
  return (
    <div className="flex text-muted-foreground">
      <KbdShortcut keys={keys} variant="hint" />
    </div>
  );
}

function GuideCardFooter({
  step,
  stepCount,
  primaryRef,
  nextGuide,
  onBack,
  onNext,
  onDisable,
}: GuideCardProps): ReactElement {
  const { t } = useUiTranslation();
  const isLast = step >= stepCount - 1;
  const goesOn = isLast && nextGuide !== undefined;
  const doneLabel = goesOn ? t("guides.tour.finish", "Finish") : t("guides.card.done", "Got it");
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {stepCount > 1 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("guides.card.progress", "Step {{current}} of {{total}}", {
              current: step + 1,
              total: stepCount,
            })}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {step > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={onBack}>
              {t("guides.card.back", "Back")}
            </Button>
          )}
          <Button
            ref={primaryRef}
            type="button"
            variant={goesOn ? "ghost" : "default"}
            size="sm"
            onClick={onNext}
          >
            {isLast ? doneLabel : t("guides.card.next", "Next")}
          </Button>
        </div>
      </div>
      {goesOn && nextGuide}
      {onDisable && (
        <button
          type="button"
          onClick={onDisable}
          className="self-start rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          {t("guides.card.disable", "Don't show guides")}
        </button>
      )}
    </div>
  );
}
