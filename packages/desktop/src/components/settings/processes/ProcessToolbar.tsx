import { useRef, type ReactElement } from "react";
import { FoldVertical, ListFilter, UnfoldVertical, X, type LucideIcon } from "lucide-react";
import { HintTooltip } from "@/components/HintTooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiTranslation } from "@/lib/i18n/ui";

/** `onFoldAll` folds or unfolds every conversation shown; the flat list has none to fold. */
export function ProcessToolbar({
  query,
  onQueryChange,
  onFoldAll,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  onFoldAll?: (open: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex items-center gap-3 border-b border-border/50 px-5 py-2 phone:px-4">
      <FilterField query={query} onQueryChange={onQueryChange} />
      {onFoldAll && (
        <div className="-mr-1.5 ml-auto flex shrink-0 items-center gap-0.5">
          <FoldAllButton
            icon={UnfoldVertical}
            label={t("system.processes.expandAll", "Expand all conversations")}
            onClick={() => onFoldAll(true)}
          />
          <FoldAllButton
            icon={FoldVertical}
            label={t("system.processes.collapseAll", "Collapse all conversations")}
            onClick={() => onFoldAll(false)}
          />
        </div>
      )}
    </div>
  );
}

function FilterField({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (query: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const label = t("system.processes.filter", "Filter projects and processes");
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center rounded-md border border-border bg-background/60 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 desktop:max-w-72 phone:h-11">
      <ListFilter aria-hidden className="ml-2 size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={inputRef}
        variant="ghost"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="h-full flex-1 px-2 text-xs text-ellipsis"
      />
      {query && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("sidebar.filterInput.clearFilter", "Clear filter")}
          title={t("sidebar.filterInput.clearFilterEsc", "Clear filter (Esc)")}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
          className="mr-0.5 text-muted-foreground phone:mr-0 phone:size-11"
        >
          <X />
        </Button>
      )}
    </div>
  );
}

function FoldAllButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}): ReactElement {
  return (
    <HintTooltip hint={label}>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        onClick={onClick}
        className="text-muted-foreground phone:size-11"
      >
        <Icon className="size-3.5" />
      </Button>
    </HintTooltip>
  );
}
