import {
  memo,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type Ref,
} from "react";
import { Command as CommandPrimitive } from "cmdk";
import { toast } from "sonner";
import { Command } from "@/components/ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { addChips, viewQueryOf, type FilterChip } from "@/lib/agents-view/agents-filter";
import type { FacetValue, FinderEntry } from "@/lib/agents-view/agents-finder";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { FinderBox } from "./AgentsFinderBox";
import { AgentsFinderResults } from "./AgentsFinderResults";
import { chipLabel, finderFacets } from "./finder-facets";
import type { AgentsData } from "./useAgentsData";
import type { AgentsFilterSets } from "./useAgentsFilterSets";

export interface AgentsFinderHandle {
  focus: () => void;
}

interface AgentsFinderProps {
  ref: Ref<AgentsFinderHandle>;
  data: AgentsData;
  shown: readonly number[];
  filter: AgentsFilterSets;
  /** The list of answers is open: the saved views need their counts. */
  onBrowse: (browsing: boolean) => void;
  goTo: (id: number) => void;
}

/**
 * One field for two questions: where is this agent, and which ones to keep.
 * Picking an agent goes to it; picking a value keeps the agents that have it,
 * as a chip in the field.
 */
export const AgentsFinder = memo(function AgentsFinder({
  ref,
  data,
  shown,
  filter,
  onBrowse,
  goTo,
}: AgentsFinderProps): ReactElement {
  const { t } = useUiTranslation();
  const chips = useAgentsViewStore((state) => state.chips);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpenState] = useState(false);
  const facets = useMemo(() => finderFacets(data.facts), [data.facts]);
  const setOpen = useCallback(
    (next: boolean): void => {
      setOpenState(next);
      onBrowse(next);
      // Words left in a closed field would read as a filter that is on.
      if (!next) setQuery("");
    },
    [onBrowse],
  );
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);
  const setChips = (next: readonly FilterChip[]): void =>
    useAgentsViewStore.getState().setFilter({ scope: "active", chips: next });
  const pick = (entry: FinderEntry): void => {
    setOpen(false);
    if (entry.kind === "go") goTo(entry.id);
    else setChips(addChips(chips, chipsOf(entry)));
  };
  const saveView = useSaveView(filter, chips, facets, data);
  const keys = useShortcutLabel("agents-search");

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Backspace" && query === "" && chips.length > 0) setChips(chips.slice(0, -1));
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (open) setOpen(false);
    else inputRef.current?.blur();
  };
  return (
    <Command
      shouldFilter={false}
      // cmdk names its input after this; an `aria-label` on the input is ignored.
      label={t("agents.view.finder.label", "Find an agent or filter")}
      className="h-auto min-w-40 flex-1 overflow-visible bg-transparent"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <FinderBox
            ref={boxRef}
            inputRef={inputRef}
            isSearching={filter.isSearching}
            chips={chips}
            labelOf={(chip) => chipLabel(chip, facets, filter.views.views)}
            onRemoveChip={(chip) => setChips(chips.filter((other) => other !== chip))}
          >
            <CommandPrimitive.Input
              ref={inputRef}
              value={query}
              onValueChange={(next) => {
                setQuery(next);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onKeyDown}
              aria-expanded={open}
              placeholder={
                chips.length > 0 ? undefined : t("agents.view.finder.placeholder", "Find or filter")
              }
              title={keys}
              className="h-full min-w-16 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </FinderBox>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-(--radix-popover-trigger-width) min-w-80 p-0"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (isInside(boxRef.current, event.target)) event.preventDefault();
          }}
        >
          <AgentsFinderResults
            query={query}
            data={data}
            facets={facets}
            chips={chips}
            shown={shown}
            filter={filter}
            onPick={pick}
            onSaveView={saveView}
          />
        </PopoverContent>
      </Popover>
    </Command>
  );
});

function isInside(box: HTMLElement | null, target: EventTarget | null): boolean {
  return target instanceof Node && box?.contains(target) === true;
}

function chipsOf(entry: Exclude<FinderEntry, { kind: "go" }>): readonly FilterChip[] {
  return entry.kind === "view" ? [{ key: "view", value: entry.viewId }] : entry.chips;
}

/** Keep the filter as a saved view, in the sidebar too; null when a view can't say it. */
function useSaveView(
  { views }: AgentsFilterSets,
  chips: readonly FilterChip[],
  facets: readonly FacetValue[],
  { projects }: AgentsData,
): (() => void) | null {
  const { t } = useUiTranslation();
  const query = useMemo(
    () => viewQueryOf(chips, (projectId) => projects.get(Number(projectId))?.name),
    [chips, projects],
  );
  if (query === null || !views.loaded) return null;
  if (views.views.some((view) => view.query === query)) return null;
  return () => {
    const name = chips.map((chip) => chipLabel(chip, facets, views.views)).join(", ");
    views.saveViews([...views.views, { id: crypto.randomUUID(), name, query }]);
    toast(
      t("agents.view.finder.viewSaved", "View “{{name}}” saved. The sidebar lists it too.", {
        name,
      }),
    );
  };
}
