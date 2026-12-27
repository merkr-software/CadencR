import { useMemo } from "react";
import type { AgentFacts } from "@/lib/agents-view/agents-filter";
import {
  listByGroup,
  searchAgents,
  type Grouping,
  type ListedGroup,
} from "@/lib/agents-view/composer-list";
import { useUiTranslation } from "@/lib/i18n/ui";
import { finderFacets } from "../finder-facets";
import type { AgentsData } from "../useAgentsData";

export interface ListedAgents {
  groups: readonly ListedGroup[];
  /** The agents of all the groups, one after the other. */
  rows: readonly AgentFacts[];
  counts: number[];
}

/** What the list shows: every agent by group, or those the search finds. */
export function useListedAgents(
  { facts }: AgentsData,
  query: string,
  grouping: Grouping,
): ListedAgents {
  const { t } = useUiTranslation();
  return useMemo(() => {
    const quote = (words: string): string =>
      t("agents.view.compose.quote", "“{{words}}”", { words });
    const others = t("agents.view.compose.others", "No agent chosen yet");
    const input = { facts, facets: finderFacets(facts), quote, others };
    const groups = query.trim() === "" ? listByGroup(input, grouping) : searchAgents(input, query);
    return {
      groups,
      rows: groups.flatMap((group) => group.agents),
      counts: groups.map((group) => group.agents.length),
    };
  }, [facts, grouping, query, t]);
}
