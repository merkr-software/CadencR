import { queryTokens } from "@/lib/command-palette/palette-score";
import { NAME_COLLATOR } from "@/lib/sidebar-lens";
import { isCoordinator, NO_MISSION, sameChip, type AgentFacts } from "./agents-filter";
import { namesFacet, type FacetValue } from "./agents-finder";
import { bringsAgents, groupOf, inGroup, type FollowedGroup } from "./followed-group";

export const GROUPINGS = ["mission", "project", "state", "provider"] as const;
export type Grouping = (typeof GROUPINGS)[number];

export interface ListedGroup {
  group: FollowedGroup;
  agents: readonly AgentFacts[];
  canFollow: boolean;
}

export interface ListInput {
  facts: readonly AgentFacts[];
  facets: readonly FacetValue[];
  /** The words around what the user typed, in their language: “cart”. */
  quote: (words: string) => string;
  /** What the agents that no group of the list holds are called. */
  others: string;
}

/**
 * Every agent, by what it has in common with others. In an order that only a new
 * agent changes: the list must not move under the pointer while agents work.
 */
export function listByGroup(
  { facts, facets, others }: ListInput,
  by: Grouping,
): readonly ListedGroup[] {
  const listed = groupValues(facts, facets, by).map(({ chip, label }): ListedGroup => {
    const group = groupOf(label, chip);
    const agents = facts.filter((agent) => inGroup(agent, group)).sort(byLaunch);
    return { group, agents, canFollow: bringsAgents(group) };
  });
  // Such as a conversation whose agent isn't chosen yet: nothing names it to follow it.
  const known = new Set(listed.flatMap(({ agents }) => agents));
  const left = facts.filter((agent) => !known.has(agent)).sort(byLaunch);
  return [...listed, { group: groupOf(others), agents: left, canFollow: false }].filter(
    ({ agents }) => agents.length > 0,
  );
}

/** Who launched the others, then the last launched first. */
function byLaunch(a: AgentFacts, b: AgentFacts): number {
  return Number(isCoordinator(b)) - Number(isCoordinator(a)) || b.id - a.id;
}

function groupValues(
  facts: readonly AgentFacts[],
  facets: readonly FacetValue[],
  by: Grouping,
): readonly FacetValue[] {
  const values = facets.filter((facet) => facet.chip.key === by);
  // The states come in their usual order.
  if (by === "state") return values;
  if (by !== "mission") return values.sort((a, b) => NAME_COLLATOR.compare(a.label, b.label));
  const isOutside = ({ chip }: FacetValue): number => Number(chip.value === NO_MISSION);
  const latest = (value: string): number =>
    Math.max(...facts.filter((agent) => String(agent.missionId) === value).map(({ id }) => id));
  return values.sort(
    (a, b) => isOutside(a) - isOutside(b) || latest(b.chip.value) - latest(a.chip.value),
  );
}

/** What a word can name. A mission's title is a sentence: its words are searched as such. */
const NAMED_KEYS = new Set(["state", "provider", "project", "label"]);

/**
 * What the user typed, read two ways: as the names of states, providers,
 * projects and labels ("codex failed"), then as words of a title or a mission.
 * Both when both find someone, each agent once.
 */
export function searchAgents(input: ListInput, query: string): readonly ListedGroup[] {
  const tokens = queryTokens(query);
  const words = tokens.join(" ");
  const asWords: FollowedGroup = { name: input.quote(words), chips: [], words };
  const groups = [namedGroup(input, tokens), asWords].filter((group) => group !== null);
  const seen = new Set<number>();
  const listed = groups.map((group) => {
    const agents = input.facts
      .filter((agent) => inGroup(agent, group) && !seen.has(agent.id))
      .sort(byLaunch);
    for (const agent of agents) seen.add(agent.id);
    return { group, agents, canFollow: bringsAgents(group) };
  });
  const found = listed.filter(({ agents }) => agents.length > 0);
  // Nobody yet: the next ones can still be followed.
  return found.length > 0 ? found : listed.slice(0, 1);
}

function namedGroup({ facets, quote }: ListInput, tokens: readonly string[]): FollowedGroup | null {
  const named: FacetValue[] = [];
  const left: string[] = [];
  for (const token of tokens) {
    const facet = facets.find(
      (candidate) => NAMED_KEYS.has(candidate.chip.key) && namesFacet(candidate, token),
    );
    if (!facet) left.push(token);
    else if (!named.some((other) => sameChip(other.chip, facet.chip))) named.push(facet);
  }
  if (named.length === 0) return null;
  const words = left.join(" ");
  const names = [...named.map((facet) => facet.label), ...(words ? [quote(words)] : [])];
  return { name: names.join(", "), chips: named.map((facet) => facet.chip), words };
}
