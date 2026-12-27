import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import {
  BookmarkIcon,
  BookmarkPlusIcon,
  ListFilterIcon,
  MessageSquareTextIcon,
} from "lucide-react";
import { AgentCardStatusGlyph } from "@/components/UnifiedAgentCardStatus";
import { CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import type { AgentFacts, FilterChip } from "@/lib/agents-view/agents-filter";
import { findAgents, type FacetValue, type FinderEntry } from "@/lib/agents-view/agents-finder";
import { useUiTranslation } from "@/lib/i18n/ui";
import { chipLabel } from "./finder-facets";
import type { AgentsData } from "./useAgentsData";
import type { AgentsFilterSets } from "./useAgentsFilterSets";

interface AgentsFinderResultsProps {
  query: string;
  data: AgentsData;
  facets: readonly FacetValue[];
  chips: readonly FilterChip[];
  shown: readonly number[];
  filter: AgentsFilterSets;
  onPick: (entry: FinderEntry) => void;
  onSaveView: (() => void) | null;
}

/** What the field answers, by what picking it does. */
export const AgentsFinderResults = memo(function AgentsFinderResults({
  query,
  data,
  facets,
  chips,
  shown,
  filter,
  onPick,
  onSaveView,
}: AgentsFinderResultsProps): ReactElement {
  const { t } = useUiTranslation();
  const { facts } = data;
  const { sets, views } = filter;
  // Not deferred: the list preselects its first row in the commit of the key
  // press, and Enter picks that row.
  const entries = useMemo(
    () =>
      findAgents({
        query,
        agents: facts,
        facets,
        chips,
        sets,
        views: views.views,
        isOnScreen: (id) => shown.includes(id),
      }),
    [chips, facets, facts, query, sets, shown, views.views],
  );
  const agents = useMemo(() => new Map(facts.map((agent) => [agent.id, agent])), [facts]);
  const groups = groupEntries(entries);
  const isBlank = query.trim() === "";
  return (
    <CommandList className="max-h-96">
      {groups.map(({ kind, entries: rows }) => (
        <CommandGroup key={kind} heading={<Heading kind={kind} />}>
          {rows.map((entry) => (
            <Row
              key={entryKey(entry)}
              entry={entry}
              agent={entry.kind === "go" ? agents.get(entry.id) : undefined}
              isOnScreen={entry.kind === "go" && shown.includes(entry.id)}
              facets={facets}
              onPick={onPick}
            />
          ))}
        </CommandGroup>
      ))}
      {isBlank && onSaveView && (
        <CommandGroup>
          <CommandItem value="save-view" onSelect={onSaveView} className="text-xs">
            <BookmarkPlusIcon />
            {t("agents.view.finder.saveView", "Save this filter as a view")}
          </CommandItem>
        </CommandGroup>
      )}
      {entries.length === 0 && !(isBlank && onSaveView) && (
        <p className="px-3 py-3 text-xs leading-relaxed text-muted-foreground">
          {isBlank
            ? t(
                "agents.view.finder.hint",
                "Type the name of an agent to go to it, or a project, a state, a label to keep only those.",
              )
            : t("agents.view.finder.noResult", "Nothing matches")}
        </p>
      )}
    </CommandList>
  );
});

interface EntryGroup {
  kind: FinderEntry["kind"];
  entries: FinderEntry[];
}

/** Entries come sorted: consecutive ones of a kind make a group. */
function groupEntries(entries: readonly FinderEntry[]): EntryGroup[] {
  const groups: EntryGroup[] = [];
  for (const entry of entries) {
    const group = groups.find((candidate) => candidate.kind === entry.kind);
    if (group) group.entries.push(entry);
    else groups.push({ kind: entry.kind, entries: [entry] });
  }
  return groups;
}

function Heading({ kind }: { kind: FinderEntry["kind"] }): string {
  const { t } = useUiTranslation();
  if (kind === "go") return t("agents.view.finder.group.go", "Go to");
  if (kind === "view") return t("agents.view.finder.group.views", "Saved views");
  return t("agents.view.finder.group.keep", "Keep only");
}

function entryKey(entry: FinderEntry): string {
  if (entry.kind === "go") return `go-${entry.id}`;
  if (entry.kind === "view") return `view-${entry.viewId}`;
  return `keep-${entry.chips.map((chip) => `${chip.key}:${chip.value}`).join("+")}`;
}

function Row({
  entry,
  agent,
  isOnScreen,
  facets,
  onPick,
}: {
  entry: FinderEntry;
  agent: AgentFacts | undefined;
  isOnScreen: boolean;
  facets: readonly FacetValue[];
  onPick: (entry: FinderEntry) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  let content: ReactNode;
  if (entry.kind === "go") {
    content = agent && (
      <>
        <AgentCardStatusGlyph state={agent.state} kind={null} />
        <span className="min-w-0 flex-1 truncate">{agent.title}</span>
        <span className="max-w-28 shrink-0 truncate text-muted-foreground">
          {agent.projectName}
        </span>
        <Trailing>
          {isOnScreen
            ? t("agents.view.finder.onScreen", "on screen")
            : t("agents.view.finder.bring", "add")}
        </Trailing>
      </>
    );
  } else if (entry.kind === "view") {
    content = (
      <>
        <BookmarkIcon />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        <Trailing>{entry.count}</Trailing>
      </>
    );
  } else {
    const [first] = entry.chips;
    // The messages are searched once the filter is picked, not at each key.
    const isMessageSearch = first?.key === "text";
    content = (
      <>
        {isMessageSearch ? <MessageSquareTextIcon /> : <ListFilterIcon />}
        <span className="min-w-0 flex-1 truncate">
          {isMessageSearch
            ? t("agents.view.finder.messagesWith", "Messages with “{{words}}”", {
                words: first.value,
              })
            : entry.chips.map((chip) => chipLabel(chip, facets, [])).join(" + ")}
        </span>
        {!isMessageSearch && <Trailing>{entry.count}</Trailing>}
      </>
    );
  }
  return (
    <CommandItem value={entryKey(entry)} onSelect={() => onPick(entry)} className="text-xs">
      {content}
    </CommandItem>
  );
}

function Trailing({ children }: { children: ReactNode }): ReactElement {
  return <span className="shrink-0 text-muted-foreground tabular-nums">{children}</span>;
}
