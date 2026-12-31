import { useEffect, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getSearchMessagesQueryOptions,
  useListProjects,
  type MessageSearchHit,
  type Project,
} from "@/api/generated";
import { useCrossProjectConversations } from "@/hooks/useCrossProjectConversations";
import { useSidebarViews, type SidebarViews } from "@/hooks/useSidebarViews";
import type { FilterChip, FilterSets } from "@/lib/agents-view/agents-filter";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { applySidebarView, parseSidebarViewQuery } from "@/lib/sidebar-views";

const NO_PROJECTS: Project[] = [];
/** The most conversations the message search returns. */
const MESSAGE_SEARCH_LIMIT = 30;

export interface AgentsFilterSets {
  sets: FilterSets;
  views: SidebarViews;
  isSearching: boolean;
  /** Why a message search has no result, and how to run it again. */
  error: unknown;
  retry: () => void;
}

/**
 * The conversations of each saved view and of each message search, for the
 * filter chips that name one. `browsing` is the finder being open: it counts
 * every view then, which reads the worktrees of all projects.
 */
export function useAgentsFilterSets(
  chips: readonly FilterChip[],
  browsing: boolean,
): AgentsFilterSets {
  const views = useSidebarViews();
  const viewIds = useViewMembers(
    views,
    (browsing && views.views.length > 0) || chips.some((chip) => chip.key === "view"),
  );
  const searches = useMemo(
    () => chips.filter((chip) => chip.key === "text").map((chip) => chip.value),
    [chips],
  );
  const hits = useQueries({ queries: searches.map(messageSearch), combine: combineHits });
  useEffect(() => {
    if (!hits.error) return;
    toast.error(
      apiErrorMessage(
        hits.error,
        translateUi("agents.view.finder.searchFailed", "Could not search the messages"),
      ),
      { id: "agents-view-message-search" },
    );
  }, [hits.error]);
  return useMemo(
    () => ({
      sets: {
        view: (viewId) => viewIds.get(viewId),
        text: (words) => hits.found[searches.indexOf(words)],
      },
      views,
      isSearching: hits.isFetching,
      error: hits.error,
      retry: hits.retry,
    }),
    [hits, searches, viewIds, views],
  );
}

function messageSearch(words: string) {
  return getSearchMessagesQueryOptions(
    { q: words, limit: MESSAGE_SEARCH_LIMIT, active_only: true },
    { query: { select: featureIdsOf } },
  );
}

// Both at module level, so TanStack memoizes their results between renders.
function featureIdsOf(hits: MessageSearchHit[]): ReadonlySet<number> {
  return new Set(hits.map((hit) => hit.feature_id));
}

function combineHits(results: UseQueryResult<ReadonlySet<number>, unknown>[]) {
  return {
    found: results.map((result) => result.data),
    error: results.find((result) => result.error)?.error ?? null,
    isFetching: results.some((result) => result.isFetching),
    retry: () => {
      for (const { isError, refetch } of results) if (isError) void refetch();
    },
  };
}

function useViewMembers(
  { views }: SidebarViews,
  enabled: boolean,
): ReadonlyMap<string, ReadonlySet<number>> {
  const { features, context } = useCrossProjectConversations("count", enabled);
  const { data: projects = NO_PROJECTS } = useListProjects();
  return useMemo(() => {
    if (!enabled) return new Map();
    return new Map(
      views.map((view) => {
        const filter = parseSidebarViewQuery(view.query, projects);
        const shown = applySidebarView(features, filter, context);
        return [view.id, new Set(shown.map((feature) => feature.id))];
      }),
    );
  }, [context, enabled, features, projects, views]);
}
