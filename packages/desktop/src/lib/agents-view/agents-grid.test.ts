import { describe, expect, it } from "vitest";
import { agent, chip, world } from "@/test/agents-view-facts";
import {
  ACTIVE_GRID_ID,
  addAll,
  addAt,
  autoName,
  followGroup,
  isBlankGrid,
  membershipOf,
  moveToEnd,
  newGrid,
  removeAll,
  revertMembers,
  settleGrid,
  settleGrids,
  unfollowGroup,
  uniqueName,
} from "./agents-grid";
import { groupOf } from "./followed-group";
import { isTidyable } from "./screen-members";

const SHOP = groupOf("Shop", chip("project", "1"));
const DOCS = groupOf("Docs", chip("project", "2"));
const FAILED = groupOf("Failed", chip("state", "failed"));
const mission = { missionId: 1, missionName: "Currencies" };

describe("settleGrid", () => {
  it("fills the first grid with whoever works or waits", () => {
    const agents = world([agent(1), agent(2, { state: "idle" }), agent(3, { state: "waiting" })]);
    expect(settleGrid(newGrid(ACTIVE_GRID_ID), agents).screen).toEqual([3, 1]);
  });

  it("brings to another grid only the agents of the groups it follows", () => {
    const agents = world([agent(1), agent(2, { projectId: 2 }), agent(3, { state: "idle" })]);
    const grid = newGrid(1, { follows: [SHOP] });
    expect(settleGrid(grid, agents).screen).toEqual([1]);
    expect(settleGrid(newGrid(2), agents).screen).toEqual([]);
  });

  it("puts the coordinator of a mission before those it launched", () => {
    const agents = world([
      agent(3, { ...mission, state: "waiting" }),
      agent(2, mission),
      agent(1, mission),
    ]);
    const grid = newGrid(1, { follows: [groupOf("Currencies", chip("mission", "1"))] });
    expect(settleGrid(grid, agents).screen).toEqual([1, 3, 2]);
  });

  it("lets no agent that works alone go before one that waits", () => {
    const agents = world([agent(4), agent(2, { ...mission, state: "waiting" })]);
    expect(settleGrid(newGrid(1, { follows: [SHOP] }), agents).screen).toEqual([2, 4]);
  });

  it("keeps an agent picked in a grid of the user's, and lets the first grid tidy it", () => {
    const worked = world([agent(1, { state: "working" })]);
    const picked = { screen: [1], picked: [1] };
    const own = settleGrid(newGrid(1, picked), worked);
    const first = settleGrid(newGrid(ACTIVE_GRID_ID, picked), worked);
    expect(isTidyable(own, 1, "idle", false)).toBe(false);
    expect(isTidyable(first, 1, "idle", false)).toBe(true);
  });

  it("returns the same grids when nothing changed", () => {
    const agents = world([agent(1)]);
    const grids = settleGrids([newGrid(ACTIVE_GRID_ID), newGrid(1, { follows: [SHOP] })], agents);
    expect(settleGrids(grids, agents)).toBe(grids);
  });
});

describe("following a group", () => {
  const agents = world([
    agent(1),
    agent(2, { state: "failed" }),
    agent(3, { projectId: 2, state: "failed" }),
    agent(4, { projectId: 2 }),
  ]);

  it("brings back those taken off before", () => {
    const grid = newGrid(1, { removed: [{ id: 1, state: "working" }] });
    expect(followGroup(grid, SHOP, agents.agents).removed).toEqual([]);
    expect(followGroup(grid, DOCS, agents.agents).removed).toHaveLength(1);
  });

  it("follows the same group only once", () => {
    const grid = followGroup(newGrid(1), SHOP, agents.agents);
    expect(followGroup(grid, { ...SHOP, name: "Renamed" }, agents.agents)).toBe(grid);
  });

  it("takes off only those that group alone brought", () => {
    const both = settleGrid(newGrid(1, { follows: [SHOP, FAILED] }), agents);
    expect([...both.screen].sort()).toEqual([1, 2, 3]);
    const grid = unfollowGroup(addAll(both, [4]), SHOP, agents.agents);
    expect([...grid.screen].sort()).toEqual([2, 3, 4]);
  });

  it("keeps one that another followed state brought and that has changed since", () => {
    const both = settleGrid(newGrid(1, { follows: [SHOP, FAILED] }), agents);
    const later = world([agent(1), agent(2), agent(3, { projectId: 2, state: "working" })]);
    expect(unfollowGroup(both, SHOP, later.agents).screen).toEqual([3]);
  });
});

describe("changing who is in a grid", () => {
  const stateOf = () => "idle" as const;

  it("adds, takes off and moves without losing the others' places", () => {
    const grid = addAll(newGrid(1), [1, 2, 3]);
    expect(moveToEnd(grid, 1).screen).toEqual([2, 3, 1]);
    expect(moveToEnd(grid, 9)).toMatchObject({ screen: [1, 2, 3, 9], picked: [1, 2, 3, 9] });
    expect(removeAll(grid, [1, 3], stateOf)).toMatchObject({ screen: [2], picked: [2] });
  });

  it("gives the large place to the one put there, and to the first when it is left", () => {
    const grid = { ...addAll(newGrid(1, { layout: "lead" }), [1, 2, 3]), leadId: 2 };
    expect(addAt(grid, 9, 2)).toMatchObject({ screen: [1, 9, 2, 3], leadId: 9 });
    expect(addAt(grid, 9, 3)).toMatchObject({ screen: [1, 2, 9, 3], leadId: 2 });
    expect(moveToEnd(grid, 2)).toMatchObject({ screen: [1, 3, 2], leadId: null });
    expect(moveToEnd(grid, 1)).toMatchObject({ screen: [2, 3, 1], leadId: 2 });
  });

  it("tells how each agent came", () => {
    const places = { screen: [1, 2], picked: [1] };
    const how = (id: number) => [
      membershipOf(newGrid(1, places), id),
      membershipOf(newGrid(ACTIVE_GRID_ID, places), id),
    ];
    expect([1, 2, 3].map(how)).toEqual([
      ["picked", "picked"],
      ["followed", "active"],
      [null, null],
    ]);
  });

  it("is blank until it has a name, an agent or a group", () => {
    expect(isBlankGrid(newGrid(1))).toBe(true);
    expect(isBlankGrid(newGrid(ACTIVE_GRID_ID))).toBe(false);
    expect(isBlankGrid(newGrid(1, { name: "Later" }))).toBe(false);
    expect(isBlankGrid(newGrid(1, { follows: [SHOP] }))).toBe(false);
  });
});

describe("revertMembers", () => {
  const agents = world([
    agent(1),
    agent(2),
    agent(3, { projectId: 2 }),
    agent(4, { projectId: 2 }),
  ]);
  const before = settleGrid(newGrid(1, { follows: [SHOP] }), agents);

  it("undoes an addition, and keeps what was added, moved and named since", () => {
    const after = addAll(before, [3]);
    const now = { ...moveToEnd(addAll(after, [4]), 1), name: "Mine", columns: 2 };
    expect(now.screen).toEqual([2, 3, 4, 1]);
    expect(revertMembers(now, before, after)).toMatchObject({
      screen: [2, 4, 1],
      picked: [4],
      name: "Mine",
      columns: 2,
    });
  });

  it("undoes a group no longer followed: its agents come back to their places", () => {
    const followed = settleGrid({ ...before, follows: [SHOP, DOCS] }, agents);
    const after = unfollowGroup(followed, SHOP, agents.agents);
    expect(after.screen).toEqual([3, 4]);
    expect(revertMembers(addAll(after, [9]), followed, after)).toMatchObject({
      screen: [...followed.screen, 9],
      follows: [SHOP, DOCS],
      picked: [9],
    });
  });

  it("follows a group once, though it was followed again since", () => {
    const after = unfollowGroup(before, SHOP, agents.agents);
    const now = followGroup(after, { ...SHOP }, agents.agents);
    expect(revertMembers(now, before, after).follows).toEqual([SHOP]);
  });

  it("keeps one that a group brought and that was picked since", () => {
    const after = settleGrid(followGroup(newGrid(1), DOCS, agents.agents), agents);
    expect(after.screen).toEqual([3, 4]);
    const now = addAll(after, [3]);
    expect(revertMembers(now, newGrid(1), after)).toMatchObject({ screen: [3], picked: [3] });
  });

  it("undoes a group followed: those it brought back go off again", () => {
    const off = removeAll(before, [1], () => "working");
    const after = settleGrid(followGroup({ ...off, follows: [] }, SHOP, agents.agents), agents);
    expect(after.screen).toContain(1);
    expect(revertMembers(after, { ...off, follows: [] }, after)).toEqual({ ...off, follows: [] });
  });
});

describe("autoName", () => {
  const { agents } = world([
    agent(1, { title: "Fix the cart", ...mission }),
    agent(2, { label: "infra", ...mission }),
    agent(3, { label: "infra" }),
    agent(4),
    agent(5, { projectId: 2, projectName: "Docs" }),
  ]);
  const nameOf = (...picked: number[]) => autoName(newGrid(1, { picked }), agents, [], "Mixed");

  it("reads what the grid follows, else what the picked agents share", () => {
    expect(autoName(newGrid(1, { follows: [SHOP], picked: [5] }), agents, [], "Mixed")).toBe(
      "Shop",
    );
    expect(nameOf()).toBe("");
    expect(nameOf(1)).toBe("Fix the cart");
    expect(nameOf(1, 2)).toBe("Currencies");
    expect(nameOf(2, 3)).toBe("infra");
    expect(nameOf(1, 4)).toBe("Shop");
    expect(nameOf(4, 5)).toBe("Mixed");
  });

  it("numbers a name another grid has, not its own", () => {
    const others = [newGrid(1, { name: "Shop" }), newGrid(2, { name: "Shop 2" })];
    expect(uniqueName("Shop", others)).toBe("Shop 3");
    expect(uniqueName("Docs", others)).toBe("Docs");
    expect(autoName(newGrid(1, { follows: [SHOP] }), agents, others, "Mixed")).toBe("Shop");
  });
});
