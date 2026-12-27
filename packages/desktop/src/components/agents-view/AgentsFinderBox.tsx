import type { ReactElement, ReactNode, Ref, RefObject } from "react";
import { Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import type { FilterChip } from "@/lib/agents-view/agents-filter";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { filterKeyLabel } from "./finder-facets";

/** The field's frame: a click anywhere in it types. The popover hangs from it. */
export function FinderBox({
  ref,
  inputRef,
  isSearching,
  chips,
  labelOf,
  onRemoveChip,
  children,
  ...anchor
}: {
  ref?: Ref<HTMLDivElement>;
  inputRef: RefObject<HTMLInputElement | null>;
  isSearching: boolean;
  chips: readonly FilterChip[];
  labelOf: (chip: FilterChip) => string;
  onRemoveChip: (chip: FilterChip) => void;
  children: ReactNode;
}): ReactElement {
  const Icon = isSearching ? Loader2Icon : SearchIcon;
  return (
    <div
      {...anchor}
      ref={ref}
      data-agents-finder
      onPointerDown={(event) => {
        if (event.target === inputRef.current || isChipButton(event.target)) return;
        event.preventDefault();
        inputRef.current?.focus();
      }}
      className="titlebar-no-drag flex h-8 w-full max-w-xl items-center gap-1.5 overflow-hidden rounded-lg border border-border/70 bg-card/80 px-2.5 focus-within:border-ring"
    >
      <Icon
        className={cn("size-3.5 shrink-0 text-muted-foreground", isSearching && "animate-spin")}
      />
      <Chips
        chips={chips}
        labelOf={labelOf}
        onRemove={(chip) => {
          onRemoveChip(chip);
          inputRef.current?.focus();
        }}
      />
      {children}
    </div>
  );
}

function isChipButton(target: EventTarget): boolean {
  return target instanceof Element && target.closest("button") !== null;
}

function Chips({
  chips,
  labelOf,
  onRemove,
}: {
  chips: readonly FilterChip[];
  labelOf: (chip: FilterChip) => string;
  onRemove: (chip: FilterChip) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      {chips.map((chip) => {
        const name = filterKeyLabel(chip.key);
        const value = labelOf(chip);
        return (
          <span
            key={`${chip.key}:${chip.value}`}
            className="flex h-5.5 max-w-48 shrink-0 items-center gap-1 rounded-md bg-primary/12 pr-0.5 pl-1.5 text-[11.5px] text-foreground"
          >
            <span className="shrink-0 text-muted-foreground">{name}</span>
            <span className="truncate font-medium">{value}</span>
            <button
              type="button"
              aria-label={t(
                "agents.view.finder.removeFilter",
                "Remove the filter {{name}} {{value}}",
                {
                  name,
                  value,
                },
              )}
              onClick={() => onRemove(chip)}
              className="flex size-4.5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        );
      })}
    </>
  );
}
