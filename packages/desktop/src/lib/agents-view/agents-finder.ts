import { foldText, queryTokens, scoreFields } from "@/lib/command-palette/palette-score";
import {
  addChips,
  matchesChips,
  sameChip,
  type AgentFacts,
  type FilterChip,
  type FilterKey,
  type FilterSets,
} from "./agents-filter";

/** A filter value the user can name: its words, and others that mean it. */
export interface FacetValue {
  chip: FilterChip;
  label: string;
  keywords: string;
}

export type FinderEntry =
  | { kind: "go"; id: number }
  | { kind: "keep"; chips: readonly FilterChip[]; count: number }
  | { kind: "view"; viewId: string; name: string; count: number };

const MAX_AGENTS = 6;
const MAX_FACETS = 5;
const MIN_FACET_WORD = 2;
const MIN_MESSAGE_WORDS = 3;

/** The Agents grid's former `/key:value` spellings still find their filter. */
const TYPED_KEYS: Record<string, FilterKey> = {
  status: "state",
  state: "state",
  mission: "mission",
  project: "project",
  provider: "provider",
  agent: "provider",
  label: "label",
  pr: "pr",
};

export interface FinderInput {
  query: string;
  agents: readonly AgentFacts[];
  facets: readonly FacetValue[];
  chips: readonly FilterChip[];
  sets: FilterSets;
  views: readonly { id: string; name: string }[];
  isOnScreen: (id: number) => boolean;
}

/**
 * What the field answers. It takes two questions at once: "where is this
 * agent?" (go) and "which ones do I keep?" (keep). A query made only of filter
 * words ("codex waiting") becomes one filter; an exact filter word comes first.
 */
export function findAgents(input: FinderInput): readonly FinderEntry[] {
  const { query, agents, chips, sets } = input;
  const countOf = (added: readonly FilterChip[]): number => {
    const all = addChips(chips, added);
    return agents.filter((agent) => matchesChips(agent, all, sets)).length;
  };
  const keep = (added: readonly FilterChip[]): FinderEntry => ({
    kind: "keep",
    chips: added,
    count: countOf(added),
  });
  const tokens = queryTokens(query);
  if (tokens.length === 0) {
    const values = openingFacets(input, countOf);
    return [...savedViews(input, countOf), ...values.map((facet) => keep([facet.chip]))];
  }

  const typed = typedFilter(query, input.facets);
  if (typed) return typed.map((facet) => keep([facet.chip]));

  const go = rankAgents(agents, tokens, MAX_AGENTS, input.isOnScreen).map(
    ({ id }): FinderEntry => ({ kind: "go", id }),
  );
  const { combined, single, exact } = rankFacets(input.facets, tokens, chips);
  const named = combined ? [combined] : single.map((facet) => [facet.chip]);
  const filters = [...savedViews(input, countOf, tokens), ...named.map(keep)];
  const words = query.trim();
  const said: readonly FinderEntry[] =
    words.length >= MIN_MESSAGE_WORDS ? [keep([{ key: "text", value: words }])] : [];
  // A filter comes first only when it keeps someone and, for words that spell
  // several, when they aren't the words of a title.
  const isFilter =
    exact &&
    named.some((added) => countOf(added) > 0) &&
    !(combined && agents.some((agent) => hasWords(agent.title, tokens)));
  return isFilter ? [...filters, ...go, ...said] : [...go, ...filters, ...said];
}

/** The saved views not already on, whose name has every word typed. */
function savedViews(
  { views, chips }: FinderInput,
  countOf: (added: readonly FilterChip[]) => number,
  tokens: readonly string[] = [],
): readonly FinderEntry[] {
  return views
    .filter((view) => !chips.some((chip) => sameChip(chip, { key: "view", value: view.id })))
    .filter((view) => hasWords(view.name, tokens))
    .map((view) => ({
      kind: "view",
      viewId: view.id,
      name: view.name,
      count: countOf([{ key: "view", value: view.id }]),
    }));
}

/** How many values of a kind the field offers before anything is typed. */
const OPENING: readonly (readonly [FilterKey, number])[] = [
  ["state", 4],
  ["project", 4],
  ["provider", 2],
  ["label", 2],
];

/**
 * The values that split the agents there are now, the largest groups first: the
 * empty field shows what it can do. A kind already filtered on waits for a word.
 */
function openingFacets(
  { facets, chips, agents, sets }: FinderInput,
  countOf: (added: readonly FilterChip[]) => number,
): readonly FacetValue[] {
  const total = agents.filter((agent) => matchesChips(agent, chips, sets)).length;
  return OPENING.flatMap(([key, limit]) => {
    if (chips.some((chip) => chip.key === key)) return [];
    return facets
      .filter((facet) => facet.chip.key === key && facet.chip.value !== "idle")
      .map((facet) => ({ facet, count: countOf([facet.chip]) }))
      .filter(({ count }) => count > 0 && count < total)
      .sort((a, b) => (key === "state" ? 0 : b.count - a.count))
      .slice(0, limit)
      .map(({ facet }) => facet);
  });
}

/** How well an agent answers a query, by its title first; null when it doesn't. */
function scoreAgent(agent: AgentFacts, tokens: readonly string[]): number | null {
  const match = scoreFields(tokens, [
    { text: agent.title, weight: 1 },
    { text: agent.projectName, weight: 0.4 },
    { text: agent.label ?? "", weight: 0.4 },
  ]);
  return match?.score ?? null;
}

/** The agents that answer a query, the best first; at equal score, those `isNear`. */
export function rankAgents(
  agents: readonly AgentFacts[],
  tokens: readonly string[],
  limit: number,
  isNear: (id: number) => boolean = () => false,
): readonly AgentFacts[] {
  return agents
    .flatMap((agent) => {
      const score = scoreAgent(agent, tokens);
      return score === null ? [] : [{ agent, score, near: isNear(agent.id) }];
    })
    .sort((a, b) => b.score - a.score || Number(b.near) - Number(a.near))
    .slice(0, limit)
    .map(({ agent }) => agent);
}

export function namesFacet(facet: FacetValue, token: string): boolean {
  return hasWord(`${facet.label} ${facet.keywords}`, token);
}

/** A word of the text starts with the token; a very short token must be the whole word. */
function hasWord(text: string, token: string): boolean {
  return foldText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .some((word) => (token.length <= MIN_FACET_WORD ? word === token : word.startsWith(token)));
}

function hasWords(text: string, tokens: readonly string[]): boolean {
  return tokens.every((token) => hasWord(text, token));
}

interface RankedFacets {
  /** Every word of a longer query names a filter: the filters, together. */
  combined: readonly FilterChip[] | null;
  /** What a one-word query can mean. */
  single: readonly FacetValue[];
  /** The query is a filter's name rather than part of a title. */
  exact: boolean;
}

function rankFacets(
  facets: readonly FacetValue[],
  tokens: readonly string[],
  chips: readonly FilterChip[],
): RankedFacets {
  const fresh = facets.filter((facet) => !chips.some((chip) => sameChip(chip, facet.chip)));
  if (tokens.length > 1) {
    // The title of a mission is a sentence: any word would find one.
    const values = fresh.filter((facet) => facet.chip.key !== "mission");
    const named = tokens.map((token) => values.find((facet) => namesFacet(facet, token)));
    const whole = fresh.filter((facet) => foldText(facet.label).startsWith(tokens.join(" ")));
    if (whole.length > 0)
      return { combined: null, single: whole.slice(0, MAX_FACETS), exact: true };
    if (named.includes(undefined)) return { combined: null, single: [], exact: false };
    const combined = addChips(
      [],
      named.flatMap((facet) => (facet ? [facet.chip] : [])),
    );
    return { combined, single: [], exact: true };
  }
  const [token = ""] = tokens;
  const single = token.length < MIN_FACET_WORD ? [] : fresh.filter((f) => namesFacet(f, token));
  return {
    combined: null,
    single: single.slice(0, MAX_FACETS),
    exact: single.some((facet) => foldText(facet.label).startsWith(token)),
  };
}

/** `/status:waiting` and `status:wait`: every value of that filter that fits. */
function typedFilter(query: string, facets: readonly FacetValue[]): readonly FacetValue[] | null {
  const match = /^\/?(\w+):(.*)$/.exec(query.trim());
  const key = match?.[1] ? TYPED_KEYS[match[1].toLowerCase()] : undefined;
  if (!match || !key) return null;
  const value = foldText(match[2] ?? "").replaceAll('"', "");
  return facets.filter(
    (facet) =>
      facet.chip.key === key &&
      foldText(`${facet.label} ${facet.chip.value} ${facet.keywords}`).includes(value),
  );
}
