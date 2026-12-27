import { describe, expect, it } from "vitest";
import {
  addChips,
  inScope,
  matchesChips,
  NO_FILTER_SETS,
  viewQueryOf,
  type AgentFacts,
  type FilterChip,
} from "./agents-filter";
import { findAgents, type FacetValue, type FinderInput } from "./agents-finder";

function agent(id: number, overrides: Partial<AgentFacts> = {}): AgentFacts {
  return {
    id,
    title: `Agent ${id}`,
    label: null,
    projectId: 1,
    projectName: "Boutique",
    provider: "claude_code",
    state: "working",
    pr: "none",
    origin: "me",
    ...overrides,
  };
}

const AGENTS = [
  agent(1, { title: "Page d’accueil", state: "waiting" }),
  agent(2, { title: "Paiement en plusieurs fois", provider: "codex", state: "waiting" }),
  agent(3, { title: "Traductions", provider: "codex", pr: "failing", projectId: 2 }),
  agent(4, { title: "Codex : mise à jour", state: "idle", label: "infra" }),
];

const FACETS: FacetValue[] = [
  { chip: { key: "state", value: "waiting" }, label: "Vous attend", keywords: "question bloqué" },
  { chip: { key: "state", value: "working" }, label: "Au travail", keywords: "en cours" },
  { chip: { key: "provider", value: "codex" }, label: "Codex", keywords: "" },
  { chip: { key: "project", value: "2" }, label: "Site public", keywords: "" },
  { chip: { key: "pr", value: "failing" }, label: "CI en échec", keywords: "checks" },
];

function find(query: string, overrides: Partial<FinderInput> = {}) {
  return findAgents({
    query,
    agents: AGENTS,
    facets: FACETS,
    chips: [],
    sets: NO_FILTER_SETS,
    views: [],
    isOnScreen: () => true,
    ...overrides,
  });
}

const chip = (key: FilterChip["key"], value: string): FilterChip => ({ key, value });

describe("matchesChips", () => {
  const matching = (chips: FilterChip[]) =>
    AGENTS.filter((candidate) => matchesChips(candidate, chips, NO_FILTER_SETS)).map((a) => a.id);

  it("widens within one kind and narrows across kinds", () => {
    expect(matching([chip("state", "waiting"), chip("state", "idle")])).toEqual([1, 2, 4]);
    expect(matching([chip("state", "waiting"), chip("provider", "codex")])).toEqual([2]);
    expect(matching([])).toEqual([1, 2, 3, 4]);
  });

  it("asks every message search to match", () => {
    const sets = {
      view: () => undefined,
      text: (words: string) => new Set(words === "euro" ? [1, 2] : [2, 3]),
    };
    const both = [chip("text", "euro"), chip("text", "panier")];
    expect(AGENTS.filter((a) => matchesChips(a, both, sets)).map((a) => a.id)).toEqual([2]);
  });
});

describe("inScope", () => {
  it("counts a finished reply nobody read as something for the user", () => {
    expect(inScope("unread", "forMe")).toBe(true);
    expect(inScope("failed", "forMe")).toBe(true);
    expect(inScope("working", "forMe")).toBe(false);
    expect(inScope("working", "working")).toBe(true);
  });
});

describe("findAgents", () => {
  it("finds an agent by its title, whatever the case and accents", () => {
    expect(find("ACCUEIL")[0]).toEqual({ kind: "go", id: 1 });
  });

  it("offers a filter first when the word names one, then the agents it names", () => {
    const entries = find("codex");
    expect(entries[0]).toEqual({ kind: "keep", chips: [chip("provider", "codex")], count: 2 });
    expect(entries).toContainEqual({ kind: "go", id: 4 });
  });

  it("reads several filter words as one filter, in any order", () => {
    expect(find("bloqué codex")[0]).toEqual({
      kind: "keep",
      chips: [chip("state", "waiting"), chip("provider", "codex")],
      count: 1,
    });
  });

  it("puts a title that has all the words before the filter they also spell", () => {
    const agents = [...AGENTS, agent(5, { title: "Codex bloqué au démarrage" })];
    expect(find("codex bloqué", { agents })[0]).toEqual({ kind: "go", id: 5 });
  });

  it("puts a filter that keeps nobody after the agents it names", () => {
    const agents = AGENTS.filter((candidate) => candidate.provider !== "codex");
    expect(find("codex", { agents })[0]).toEqual({ kind: "go", id: 4 });
  });

  it("matches a filter's name in full", () => {
    expect(find("ci en")[0]).toMatchObject({ kind: "keep", chips: [chip("pr", "failing")] });
  });

  it("still understands the former /key:value spelling", () => {
    expect(find("/status:wait")).toEqual([
      { kind: "keep", chips: [chip("state", "waiting")], count: 2 },
    ]);
  });

  it("ends with a search in the messages", () => {
    expect(find("facture").at(-1)).toMatchObject({
      kind: "keep",
      chips: [chip("text", "facture")],
    });
    expect(find("fa").some((entry) => entry.kind === "keep")).toBe(false);
  });

  it("counts with the filters already there, and doesn't offer them again", () => {
    const entries = find("codex", { chips: [chip("state", "waiting")] });
    expect(entries[0]).toMatchObject({ count: 1 });
    expect(find("codex", { chips: [chip("provider", "codex")] })[0]).toEqual({ kind: "go", id: 4 });
  });

  it("offers a saved view by its name, unless it is already on", () => {
    const views = [
      { id: "v1", name: "À relire" },
      { id: "v2", name: "Facturation" },
    ];
    const named = find("relire", { views });
    expect(named).toContainEqual({ kind: "view", viewId: "v1", name: "À relire", count: 0 });
    expect(named.some((entry) => entry.kind === "view" && entry.viewId === "v2")).toBe(false);
    const on = find("relire", { views, chips: [chip("view", "v1")] });
    expect(on.some((entry) => entry.kind === "view")).toBe(false);
  });

  it("shows the saved views, then what splits the agents, before anything is typed", () => {
    const views = [{ id: "v1", name: "À relire" }];
    expect(find("", { views })).toEqual([
      { kind: "view", viewId: "v1", name: "À relire", count: 0 },
      { kind: "keep", chips: [chip("state", "waiting")], count: 2 },
      { kind: "keep", chips: [chip("state", "working")], count: 1 },
      { kind: "keep", chips: [chip("project", "2")], count: 1 },
      { kind: "keep", chips: [chip("provider", "codex")], count: 2 },
    ]);
  });

  it("offers neither a kind already filtered on nor a value every agent has", () => {
    const waiting = [chip("state", "waiting")];
    expect(find("", { chips: waiting })).toEqual([
      { kind: "keep", chips: [chip("provider", "codex")], count: 1 },
    ]);
    expect(find("", { agents: AGENTS.slice(1, 2) })).toEqual([]);
  });
});

describe("viewQueryOf", () => {
  const nameOf = (id: string) => ({ "1": "Boutique", "2": "Site public" })[id];

  it("writes the sidebar's language", () => {
    expect(
      viewQueryOf(
        [chip("state", "waiting"), chip("state", "failed"), chip("project", "2")],
        nameOf,
      ),
    ).toBe('/status:waiting|failed /project:"Site public"');
  });

  it("refuses what the sidebar can't say", () => {
    expect(viewQueryOf([chip("pr", "failing")], nameOf)).toBeNull();
    expect(viewQueryOf([chip("state", "waiting"), chip("text", "euro")], nameOf)).toBeNull();
    expect(viewQueryOf([chip("project", "99")], nameOf)).toBeNull();
    expect(viewQueryOf([], nameOf)).toBeNull();
  });
});

describe("addChips", () => {
  it("keeps one of each", () => {
    const waiting = chip("state", "waiting");
    expect(addChips([waiting], [waiting, chip("label", "infra")])).toHaveLength(2);
    expect(addChips([], [waiting, waiting])).toEqual([waiting]);
  });
});
