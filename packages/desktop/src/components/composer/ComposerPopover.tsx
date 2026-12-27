import { Children, useEffect, useId, type ReactElement, type ReactNode } from "react";
import { CircleAlertIcon } from "lucide-react";
import { KBD_HINT_PROPS, KbdShortcut } from "@/components/KbdShortcut";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/** DOM id of option `index` inside the listbox `listId` (for aria-activedescendant). */
export function composerOptionId(listId: string, index: number): string {
  return `${listId}-opt-${index}`;
}

/** Key combinations that do the same thing, and what that is. */
type KeyHint = readonly [combos: ReadonlyArray<readonly string[]>, label: string];

/** Tallest a typeahead list grows; less when the room above the prompt is short. */
export const COMPOSER_POPOVER_MAX_HEIGHT = 300;

interface ComposerPopoverProps {
  /** Listbox id — the editor's `aria-controls` / `aria-activedescendant` point here. */
  listId: string;
  /** Accessible name of the list ("Files", "Commands"…). */
  label: string;
  maxHeight?: number;
  /** The active option; -1 when Enter would insert nothing. */
  selectedIndex: number;
  /** The options answer an older query: a newer answer is on its way. */
  busy?: boolean;
  /** Status row shown instead of options (loading, empty, error). */
  status?: ReactNode;
  /** Why the options failed to load, as a red alert above them; the ones shown stay usable. */
  notice?: string | null;
  /**
   * Quiet lines above the options saying what they may be missing (not an
   * alert), rendered as given: the caller styles them.
   */
  note?: ReactNode;
  /** More on the active option, beside the list where the popover is wide enough. */
  detail?: ReactNode;
  children?: ReactNode;
}

function FooterHints({
  hasOptions,
  hasActiveOption,
}: {
  hasOptions: boolean;
  hasActiveOption: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const closeHint: KeyHint = [[["escape"]], t("conversation.composer.typeahead.close", "close")];
  // With nothing to move to or insert, only Esc is left.
  const hints: ReadonlyArray<KeyHint> = hasOptions
    ? [
        [[["up", "down"]], t("conversation.composer.typeahead.navigate", "navigate")],
        [
          hasActiveOption ? [["enter"], ["tab"]] : [["tab"]],
          t("conversation.composer.typeahead.insert", "insert"),
        ],
        closeHint,
      ]
    : [closeHint];
  return (
    // Keyboard hints mean nothing to a finger: the room goes to the list.
    <div
      {...KBD_HINT_PROPS}
      aria-hidden
      className="flex shrink-0 items-center gap-3 border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground"
    >
      {hints.map(([combos, label]) => (
        <span key={label} className="inline-flex items-center gap-1">
          {combos.map((keys) => (
            <KbdShortcut key={keys.join("+")} keys={[...keys]} variant="hint" />
          ))}
          {label}
        </span>
      ))}
    </div>
  );
}

/**
 * Shared shell for the composer's typeahead popovers (`@` files, `@@`
 * conversations, `/` commands). One look and one keyboard contract: it rises
 * from the top edge of the composer card, carries listbox semantics for screen
 * readers, and states its own keys in a quiet footer. Look: `picker/picker.css`.
 *
 * `data-composer-popover` tells the composer's Esc handling that a popover
 * owns the next Esc (it closes before anything else can react).
 */
export function ComposerPopover({
  listId,
  label,
  maxHeight = COMPOSER_POPOVER_MAX_HEIGHT,
  selectedIndex,
  busy = false,
  status,
  notice,
  note,
  detail,
  children,
}: ComposerPopoverProps): ReactElement {
  const hasOptions = !status && Children.toArray(children).length > 0;
  useEffect(() => {
    if (selectedIndex < 0) return;
    document
      .getElementById(composerOptionId(listId, selectedIndex))
      ?.scrollIntoView({ block: "nearest" });
  }, [listId, selectedIndex]);
  return (
    <div
      data-composer-popover
      data-loading={(busy && !hasOptions && !notice) || undefined}
      className="composer-picker glass-surface flex w-full flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground"
      style={{ maxHeight }}
    >
      {notice ? (
        <div
          role="alert"
          className="flex shrink-0 items-start gap-2 border-b border-border/60 px-3 py-2 text-xs text-destructive"
        >
          <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{notice}</span>
        </div>
      ) : null}
      {note}
      {status ? (
        <div
          role="status"
          className="flex min-h-8 items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
        >
          {status}
        </div>
      ) : null}
      {hasOptions ? (
        <div className="composer-picker-body min-h-0 flex-1">
          <div
            id={listId}
            role="listbox"
            aria-label={label}
            aria-busy={busy || undefined}
            className="min-h-0 overflow-y-auto py-1"
          >
            {children}
          </div>
          {detail}
        </div>
      ) : null}
      <FooterHints hasOptions={hasOptions} hasActiveOption={selectedIndex !== -1} />
    </div>
  );
}

/** A labelled group of options (e.g. "Cadencr", "Skills"). */
export function ComposerPopoverGroup({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="py-0.5">
      <div id={labelId} className="px-3 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">
        {label}
      </div>
      {children}
    </div>
  );
}

interface ComposerPopoverOptionProps {
  listId: string;
  index: number;
  selected: boolean;
  disabled?: boolean;
  title?: string;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}

/**
 * The quiet part of a row (a folder, a description), right after its name. A
 * darker ink on the selected row keeps it readable over the wash.
 */
export function ComposerPopoverMeta({
  className,
  children,
  dir,
}: {
  className?: string;
  children: ReactNode;
  dir?: "rtl";
}): ReactElement {
  return (
    <span className={cn("composer-picker-meta min-w-0 truncate text-xs", className)} dir={dir}>
      {children}
    </span>
  );
}

/** One selectable row. Mouse-down selects without blurring the editor. */
export function ComposerPopoverOption({
  listId,
  index,
  selected,
  disabled = false,
  title,
  onSelect,
  className,
  children,
}: ComposerPopoverOptionProps) {
  return (
    <div
      id={composerOptionId(listId, index)}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-selected={selected}
      title={title}
      className={cn(
        "composer-picker-row mx-1 flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 text-[13px] pointer-coarse:min-h-11 phone:min-h-11",
        disabled && "cursor-not-allowed",
        className,
      )}
      onMouseDown={(event) => {
        event.preventDefault(); // keep the caret in the editor
        if (!disabled) onSelect();
      }}
    >
      {children}
    </div>
  );
}
