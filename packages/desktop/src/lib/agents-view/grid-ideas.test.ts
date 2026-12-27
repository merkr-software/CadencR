import { describe, expect, it } from "vitest";
import type { AgentFacts } from "./agents-filter";
import { agent, chip, world } from "@/test/agents-view-facts";
import { ACTIVE_GRID_ID, newGrid, type AgentsGrid } from "./agents-grid";
import { groupOf } from "./followed-group";
import { proposeGrids } from "./grid-ideas";

const mission = { missionId: 1, missionName: "Currencies" };
const docs = { projectId: 2, projectName: "Docs" };
const FACTS = [
  agent(1, mission),
  agent(2, { ...mission, state: "waiting" }),
  agent(3, { ...mission, state: "unread" }),
  agent(4, docs),
  agent(5, { ...docs, state: "idle" }),
];

function propose(facts: readonly AgentFacts[], grids: readonly AgentsGrid[] = []) {
  return proposeGrids({
    ...world(facts),
    grids: [newGrid(ACTIVE_GRID_ID), ...grids, newGrid(9)],
    gridId: 9,
    previousGridId: ACTIVE_GRID_ID,
    names: { calling: "Waiting for you", unread: "To read", alone: "Outside missions" },
  });
}

describe("proposeGrids", () => {
  it("offers only grids that would hold someone now", () => {
    expect(propose(FACTS).map(({ kind, preview }) => [kind, preview.screen])).toEqual([
      ["mission", [1, 2, 3]],
      ["calling", [2]],
      ["unread", [3]],
      ["project", [1, 2, 3]],
      ["alone", [4]],
    ]);
    expect(propose([agent(1, { state: "idle" })])).toEqual([]);
  });

  it("gives the coordinator of a mission the large place, and keeps it there", () => {
    const [idea] = propose(FACTS);
    expect(idea.seed).toMatchObject({ picked: [1], layout: "lead", leadId: 1 });
  });

  it("starts a mission whose first agent is archived without a large place", () => {
    const [idea] = propose(FACTS.filter(({ id }) => id !== 1));
    expect(idea).toMatchObject({ kind: "mission", seed: { picked: [] } });
    expect(idea.seed.layout).toBeUndefined();
  });

  it("leaves out a group that already has its grid", () => {
    const made = newGrid(3, { name: "Mine", follows: [groupOf("x", chip("mission", "1"))] });
    const ideas = propose(FACTS, [made]);
    expect(ideas.map(({ kind }) => kind)).not.toContain("mission");
  });

  it("offers a copy of the user's last grid, without its name", () => {
    const made = newGrid(3, { name: "Bugs", isAutoNamed: false, picked: [4], screen: [4] });
    const copy = propose(FACTS, [made]).at(-1);
    expect(copy).toMatchObject({ kind: "copy", name: "Bugs", seed: { picked: [4] } });
    expect(copy?.preview).toMatchObject({ id: 9, name: "", isAutoNamed: true });
  });

  it("offers neither a project nor the others when there is only one", () => {
    const kinds = propose([agent(1), agent(2)]).map(({ kind }) => kind);
    expect(kinds).toEqual([]);
  });
});
