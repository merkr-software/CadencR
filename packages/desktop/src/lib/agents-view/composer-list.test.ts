import { describe, expect, it } from "vitest";
import { finderFacets } from "@/components/agents-view/finder-facets";
import { agent } from "@/test/agents-view-facts";
import { listByGroup, searchAgents, type Grouping, type ListedGroup } from "./composer-list";

const mission = { missionId: 2, missionName: "Currencies" };
const FACTS = [
  agent(1, { title: "Home page", projectId: 2, projectName: "Docs", state: "idle" }),
  agent(2, { title: "Currencies", ...mission }),
  agent(3, { title: "Exchange rates", ...mission, provider: "codex", state: "failed" }),
  agent(4, { title: "PDF invoices", ...mission, state: "waiting" }),
  agent(5, { title: "Codex upgrade", state: "idle" }),
];
const input = {
  facts: FACTS,
  facets: finderFacets(FACTS),
  quote: (words: string) => `“${words}”`,
  others: "No agent chosen yet",
};
const read = (groups: readonly ListedGroup[]) =>
  groups.map(({ group, agents }) => [group.name, ...agents.map(({ id }) => id)]);

describe("listByGroup", () => {
  it.each<[Grouping, unknown[]]>([
    [
      "mission",
      [
        ["Currencies", 2, 4, 3],
        ["Outside missions", 5, 1],
      ],
    ],
    [
      "project",
      [
        ["Docs", 1],
        ["Shop", 2, 5, 4, 3],
      ],
    ],
    [
      "state",
      [
        ["Waiting on you", 4],
        ["Failed", 3],
        ["Working", 2],
        ["Idle", 5, 1],
      ],
    ],
    [
      "provider",
      [
        ["Claude", 2, 5, 4, 1],
        ["Codex", 3],
      ],
    ],
  ])("lists every agent once by %s", (by, expected) => {
    expect(read(listByGroup(input, by))).toEqual(expected);
  });

  it("keeps the conversations whose agent isn't chosen yet, which nothing can follow", () => {
    const facts = [...FACTS, agent(6, { provider: null, state: "idle" })];
    const groups = listByGroup({ ...input, facts, facets: finderFacets(facts) }, "provider");
    expect(read(groups).at(-1)).toEqual(["No agent chosen yet", 6]);
    expect(groups.map(({ canFollow }) => canFollow)).toEqual([true, true, false]);
  });

  it("offers to follow every group but the agents at rest", () => {
    const states = listByGroup(input, "state");
    expect(states.filter((listed) => !listed.canFollow).map(({ group }) => group.name)).toEqual([
      "Idle",
    ]);
  });
});

describe("searchAgents", () => {
  it("reads names of states, projects and agents as a group to follow", () => {
    const [found] = searchAgents(input, "codex failed");
    expect(found.group).toEqual({
      name: "Codex, Failed",
      chips: [
        { key: "provider", value: "codex" },
        { key: "state", value: "failed" },
      ],
      words: "",
    });
    expect(read([found])).toEqual([["Codex, Failed", 3]]);
  });

  it("then looks for the same words in the titles, without showing an agent twice", () => {
    expect(read(searchAgents(input, "codex"))).toEqual([
      ["Codex", 3],
      ["“codex”", 5],
    ]);
  });

  it("narrows a named group with the words left", () => {
    expect(read(searchAgents(input, "shop pdf"))).toEqual([["Shop, “pdf”", 4]]);
  });

  it("finds the agents of a mission by its name", () => {
    expect(read(searchAgents(input, "curren"))).toEqual([["“curren”", 2, 4, 3]]);
  });

  it("offers to follow agents at rest only along with others", () => {
    const canFollow = (query: string) => searchAgents(input, query)[0].canFollow;
    expect(canFollow("inactive")).toBe(false);
    expect(canFollow("inactive shop")).toBe(false);
    expect(canFollow("inactive failed")).toBe(true);
  });

  it("still gives a group to follow when nobody matches yet", () => {
    const [found, ...others] = searchAgents(input, "refund");
    expect(others).toEqual([]);
    expect(found).toMatchObject({ canFollow: true, agents: [], group: { words: "refund" } });
  });
});
