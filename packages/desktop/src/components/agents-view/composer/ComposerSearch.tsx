import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { GROUPINGS, type Grouping } from "@/lib/agents-view/composer-list";
import { useUiTranslation } from "@/lib/i18n/ui";
import { filterKeyLabel } from "../finder-facets";

interface ComposerSearchProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (query: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  listId: string;
  /** The row the arrow keys are on. */
  currentRowId: string | undefined;
  grouping: Grouping;
  onGrouping: (grouping: Grouping) => void;
}

/** Find agents, or list them all by what they have in common. */
export function ComposerSearch({
  inputRef,
  query,
  onQuery,
  onKeyDown,
  listId,
  currentRowId,
  grouping,
  onGrouping,
}: ComposerSearchProps): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutLabel("agents-search");
  return (
    <div className="flex shrink-0 flex-col gap-2 px-2.5 pt-2.5 pb-1">
      <label className="flex h-8.5 items-center gap-2 rounded-lg border border-border/70 bg-card/80 px-2.5 focus-within:border-ring">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <Input
          ref={inputRef}
          type="text"
          variant="ghost"
          role="combobox"
          aria-expanded="true"
          aria-haspopup="grid"
          aria-controls={listId}
          aria-activedescendant={currentRowId}
          aria-label={t("agents.view.compose.search", "Find agents to put in the grid")}
          autoComplete="off"
          spellCheck={false}
          title={keys}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t(
            "agents.view.compose.placeholder",
            "Agent, project, mission, “codex failed”…",
          )}
          className="h-full flex-1 text-[13px] text-foreground"
        />
      </label>
      <ToggleGroup
        type="single"
        value={grouping}
        onValueChange={(next) => {
          const picked = GROUPINGS.find((candidate) => candidate === next);
          if (picked) onGrouping(picked);
        }}
        aria-label={t("agents.view.compose.groupBy", "Group the agents by")}
        className="w-full flex-nowrap rounded-lg"
      >
        {GROUPINGS.map((value) => (
          <ToggleGroupItem key={value} value={value} className="h-6.5 min-w-0 flex-auto px-1.5">
            <span className="truncate">{filterKeyLabel(value)}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
