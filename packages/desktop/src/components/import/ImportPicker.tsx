import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Loader2, Search } from "lucide-react";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { ImportSources } from "@/hooks/useImportSources";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  filterCandidates,
  isImportable,
  selectionState,
  type ImportCandidate,
} from "@/lib/imports/import-candidates";
import { ImportConversationList } from "./ImportConversationList";

interface ImportPickerProps {
  sources: ImportSources;
  /** The agent the list is narrowed to, picked above. */
  provider: string | null;
  onClearProvider: () => void;
  /** What Import takes: the selection, less what can no longer be imported. */
  picked: readonly ImportCandidate[];
  selected: ReadonlySet<string>;
  busy: ReadonlySet<string>;
  onToggle: (candidates: readonly ImportCandidate[]) => void;
  onImport: () => void;
  isImporting: boolean;
}

/** The conversations of every agent in one list, its filters, and the action on the selection. */
export function ImportPicker(props: ImportPickerProps): ReactElement {
  const { sources, provider, picked, selected, busy, onToggle } = props;
  const { t } = useUiTranslation();
  const [query, setQuery] = useState("");
  const [showImported, setShowImported] = useState(false);
  const { candidates } = sources;
  const shown = useMemo(
    () => filterCandidates(candidates, { provider, query, showImported }),
    [candidates, provider, query, showImported],
  );
  const selectable = useMemo(
    () => shown.filter((one) => isImportable(one) && !busy.has(one.key)),
    [shown, busy],
  );
  const importableCount = useMemo(() => candidates.filter(isImportable).length, [candidates]);
  const importedCount = candidates.length - importableCount;
  const hiddenCount = useMemo(() => {
    const shownKeys = new Set(shown.map(({ key }) => key));
    return picked.filter(({ key }) => !shownKeys.has(key)).length;
  }, [shown, picked]);

  function clearFilters(): void {
    setQuery("");
    props.onClearProvider();
  }

  const isFiltered = provider !== null || query.trim() !== "";
  return (
    <>
      <SettingsGroup
        title={
          <>
            {t("conversation.import.toImport", "To import")}
            {importableCount > 0 ? (
              <span className="ml-1 font-normal text-muted-foreground tabular-nums">
                {importableCount}
              </span>
            ) : null}
          </>
        }
        action={
          importedCount > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground phone:-ml-1 phone:h-11"
              onClick={() => setShowImported((show) => !show)}
            >
              {showImported
                ? t("conversation.import.hideImported", "Hide already imported")
                : t("conversation.import.showImported", {
                    count: importedCount,
                    defaultValue_one: "Show {{count}} already imported",
                    defaultValue_other: "Show {{count}} already imported",
                  })}
            </Button>
          ) : null
        }
      >
        {shown.length > 0 || isFiltered ? (
          <ListToolbar
            query={query}
            onQuery={setQuery}
            selectable={selectable}
            selected={selected}
            onToggle={onToggle}
          />
        ) : null}
        {shown.length > 0 ? (
          <ImportConversationList
            candidates={shown}
            selected={selected}
            busy={busy}
            onToggle={onToggle}
          />
        ) : (
          <EmptyList sources={sources} isFiltered={isFiltered} onClearFilters={clearFilters} />
        )}
      </SettingsGroup>
      {picked.length > 0 ? <ImportBar {...props} hiddenCount={hiddenCount} /> : null}
    </>
  );
}

function ListToolbar({
  query,
  onQuery,
  selectable,
  selected,
  onToggle,
}: {
  query: string;
  onQuery: (query: string) => void;
  selectable: readonly ImportCandidate[];
  selected: ReadonlySet<string>;
  onToggle: (candidates: readonly ImportCandidate[]) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = t("conversation.import.search", "Search by title or branch…");
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 phone:px-4">
      <label className="flex min-h-8 cursor-pointer items-center gap-3 text-[13px] has-disabled:cursor-default has-disabled:text-muted-foreground phone:min-h-11">
        <Checkbox
          checked={selectionState(selectable, selected)}
          disabled={selectable.length === 0}
          onCheckedChange={() => onToggle(selectable)}
        />
        <span className="tabular-nums">
          {t("conversation.import.selectAll", {
            count: selectable.length,
            defaultValue_one: "Select all ({{count}})",
            defaultValue_other: "Select all ({{count}})",
          })}
        </span>
      </label>
      <div className="relative ml-auto w-72 max-w-full phone:w-full">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            // The dialog leaves the first Escape of a search to its field.
            if (event.key === "Escape") onQuery("");
          }}
          aria-label={label}
          placeholder={label}
          className="h-8 bg-background pl-8 text-[13px] phone:h-11 phone:text-base"
        />
      </div>
    </div>
  );
}

/** Why the list is empty, from the most to the least passing reason. */
function EmptyList({
  sources: { sources, candidates },
  isFiltered,
  onClearFilters,
}: {
  sources: ImportSources;
  isFiltered: boolean;
  onClearFilters: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const hasImportable = candidates.some(isImportable);
  // Nothing yet is not nothing at all, while an agent is still being read.
  if (!hasImportable && !isFiltered && sources.some(({ state }) => state === "loading")) {
    return (
      <div role="status" className="space-y-2 p-4">
        <span className="sr-only">
          {t("conversation.import.looking", "Looking for conversations…")}
        </span>
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-10 w-full" />
        ))}
      </div>
    );
  }
  if (candidates.length === 0) {
    return (
      <EmptyMessage title={t("conversation.import.noneFound", "No conversation found")}>
        {t(
          "conversation.import.emptyHint",
          "Conversations your agents had in this project's folder or its worktrees appear here.",
        )}
      </EmptyMessage>
    );
  }
  if (!hasImportable && !isFiltered) {
    return (
      <EmptyMessage
        title={t("conversation.import.allImported", "Everything is already imported")}
      />
    );
  }
  return (
    <EmptyMessage title={t("conversation.import.noMatch", "No matching conversation")}>
      <Button variant="raised" size="sm" className="mt-2 phone:h-11" onClick={onClearFilters}>
        {t("conversation.import.clearFilters", "Clear filters")}
      </Button>
    </EmptyMessage>
  );
}

function EmptyMessage({ title, children }: { title: string; children?: ReactNode }): ReactElement {
  return (
    <div className="border-t border-border/60 px-5 py-10 text-center first:border-t-0">
      <p className="text-sm font-medium">{title}</p>
      {children ? <div className="mt-1 text-xs text-muted-foreground">{children}</div> : null}
    </div>
  );
}

/** The action on the selection: at the foot of the page while the list scrolls under it. */
function ImportBar({
  picked,
  hiddenCount,
  onImport,
  isImporting,
}: ImportPickerProps & { hiddenCount: number }): ReactElement {
  const { t } = useUiTranslation();
  const count = picked.length;
  return (
    <div className="sticky bottom-4 z-10 flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border bg-popover py-2 pr-2 pl-5 shadow-lg phone:pl-4">
      <p role="status" className="min-w-0 text-xs text-muted-foreground tabular-nums">
        {t("conversation.import.selectedCount", {
          count,
          defaultValue_one: "{{count}} selected",
          defaultValue_other: "{{count}} selected",
        })}
        {hiddenCount > 0
          ? ` · ${t("conversation.import.hiddenCount", {
              count: hiddenCount,
              defaultValue_one: "{{count}} hidden by the filters",
              defaultValue_other: "{{count}} hidden by the filters",
            })}`
          : null}
      </p>
      <Button size="sm" className="phone:h-11" disabled={isImporting} onClick={onImport}>
        {isImporting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
        {t("conversation.import.importCount", {
          count,
          defaultValue_one: "Import {{count}} conversation",
          defaultValue_other: "Import {{count}} conversations",
        })}
      </Button>
    </div>
  );
}
