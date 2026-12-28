import type { ReactElement } from "react";
import type { FeatureResources } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { filterConversations, isFiltering } from "@/lib/process-filter";
import type { ProcessSort } from "@/lib/process-usage";
import { ProcessTable } from "./ProcessTable";
import { ProcessToolbar } from "./ProcessToolbar";

export interface ProcessBrowserState {
  view: "conversation" | "flat";
  sort: ProcessSort;
  query: string;
  /** Conversations folded to their total. */
  collapsed: ReadonlySet<number>;
  /**
   * The same while a filter is on. Each new filter opens on all its matches,
   * and clearing it brings back what was folded before.
   */
  collapsedMatches: ReadonlySet<number>;
}

export function filterChange(query: string): Partial<ProcessBrowserState> {
  return { query, collapsedMatches: new Set() };
}

/** The table and what narrows it; its totals are those of what is shown. */
export function ProcessBrowser({
  conversations,
  state: { view, sort, query, collapsed, collapsedMatches },
  onChange,
}: {
  conversations: readonly FeatureResources[];
  state: ProcessBrowserState;
  onChange: (change: Partial<ProcessBrowserState>) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const filtering = isFiltering(query);
  const shown = filterConversations(conversations, query);
  const folded = filtering ? collapsedMatches : collapsed;
  const fold = (next: ReadonlySet<number>): void =>
    onChange(filtering ? { collapsedMatches: next } : { collapsed: next });
  const foldAll = (open: boolean): void =>
    fold(new Set(open ? [] : shown.map((conversation) => conversation.feature_id)));
  const toggle = (featureId: number): void => {
    const next = new Set(folded);
    if (!next.delete(featureId)) next.add(featureId);
    fold(next);
  };
  return (
    <>
      <ProcessToolbar
        query={query}
        onQueryChange={(next) => onChange(filterChange(next))}
        onFoldAll={view === "flat" ? undefined : foldAll}
      />
      {shown.length === 0 ? (
        <p role="status" className="px-5 py-6 text-center text-xs text-muted-foreground">
          {t("system.processes.noMatch", "Nothing running matches “{{query}}”.", {
            query: query.trim(),
          })}
        </p>
      ) : (
        <ProcessTable
          conversations={shown}
          flat={view === "flat"}
          sort={sort}
          onSort={(next) => onChange({ sort: next })}
          collapsed={folded}
          onToggle={toggle}
        />
      )}
    </>
  );
}
