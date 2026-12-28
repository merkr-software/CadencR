import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiTranslation } from "@/lib/i18n/ui";

/** The search field of the settings: over every page in the rail, or over one page's own list. */
export function SettingsSearchField({
  inputRef,
  label,
  query,
  onQueryChange,
  onKeyDown,
  hint,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  label: string;
  query: string;
  onQueryChange: (query: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** At the end of the empty field, e.g. the key that focuses it. */
  hint?: ReactNode;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="relative flex h-8 items-center rounded-md phone:h-11 border border-border bg-background/60 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30">
      <Search aria-hidden className="pointer-events-none ml-2.5 size-3.5 text-muted-foreground" />
      <Input
        ref={inputRef}
        variant="ghost"
        type="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="h-full flex-1 px-2 text-[13px] phone:-my-px phone:h-11 [&::-webkit-search-cancel-button]:hidden"
      />
      {query ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("settings.nav.search.clear", "Clear search")}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
          className="mr-1 text-muted-foreground phone:-my-px phone:mr-0 phone:size-11"
        >
          <X />
        </Button>
      ) : (
        hint
      )}
    </div>
  );
}
