import { z } from "zod";
import { compareAttention } from "@/lib/sidebar-attention";
import { isCoordinator, type AgentFacts } from "./agents-filter";
import { followedGroupSchema, inGroup, sameGroup, type FollowedGroup } from "./followed-group";
import { AGENTS_LAYOUTS } from "./pane-geometry";
import {
  addToScreen,
  removeFromScreen,
  revertList,
  settleScreen,
  type ScreenMembers,
  type StateOf,
} from "./screen-members";

/** The first grid: it follows every agent, and can be neither renamed nor deleted. */
export const ACTIVE_GRID_ID = 0;

const idSchema = z.number().int();
const idsSchema = z.array(idSchema);
// JSON object keys are strings; the ids they stand for are read back as such.
const sizesSchema = z.record(z.coerce.number().int(), z.number().positive().finite());

const placesShape = {
  screen: idsSchema,
  removed: z.array(
    z.object({
      id: idSchema,
      state: z.enum(["waiting", "failed", "working", "unread", "idle"]),
    }),
  ),
  layout: z.enum(AGENTS_LAYOUTS),
  leadId: idSchema.nullable(),
  widths: sizesSchema,
  splits: sizesSchema,
};

const gridSchema = z.object({
  id: idSchema,
  name: z.string(),
  isAutoNamed: z.boolean(),
  picked: idsSchema,
  follows: z.array(followedGroupSchema),
  columns: z.number().int().positive().nullable(),
  ...placesShape,
});

/** A set of agents side by side: who is in it, where, and how large. */
export interface AgentsGrid extends ScreenMembers, Readonly<GridLook> {
  id: number;
  /** Empty for the first grid, and until there is something to name it after. */
  name: string;
  /** The name still follows what the user puts in it. */
  isAutoNamed: boolean;
  follows: readonly FollowedGroup[];
}

interface GridLook {
  layout: z.infer<typeof placesShape.layout>;
  /** The most columns on screen; null for the usual number. */
  columns: number | null;
  leadId: number | null;
  widths: Readonly<Record<number, number>>;
  splits: Readonly<Record<number, number>>;
}

export type GridSeed = Partial<Omit<AgentsGrid, "id">>;

export function newGrid(id: number, seed: GridSeed = {}): AgentsGrid {
  return {
    id,
    name: "",
    isAutoNamed: id !== ACTIVE_GRID_ID,
    screen: [],
    picked: [],
    follows: [],
    removed: [],
    layout: "grid",
    columns: null,
    leadId: null,
    widths: {},
    splits: {},
    ...seed,
  };
}

/** What the page keeps on this device. */
export const savedGridsSchema = z.union([
  z.object({ gridId: idSchema, grids: z.array(gridSchema) }).refine(({ gridId, grids }) => {
    return grids[0]?.id === ACTIVE_GRID_ID && grids.some((grid) => grid.id === gridId);
  }),
  // The single screen the page had before its grids: it becomes the first one.
  z.object({ ...placesShape, added: idsSchema }).transform(({ added, ...places }) => ({
    gridId: ACTIVE_GRID_ID,
    grids: [newGrid(ACTIVE_GRID_ID, { ...places, picked: added })],
  })),
]);

/** Nothing in it and no name: leaving it is enough to be rid of it. */
export function isBlankGrid(grid: AgentsGrid): boolean {
  const { id, name, screen, picked, follows } = grid;
  const isEmpty = screen.length === 0 && picked.length === 0 && follows.length === 0;
  return id !== ACTIVE_GRID_ID && name === "" && isEmpty;
}

/** The group of the grid that brings this agent, if one does. */
export function followOf(grid: AgentsGrid, agent: AgentFacts): FollowedGroup | undefined {
  return grid.follows.find((group) => inGroup(agent, group));
}

export function isFollowing(grid: AgentsGrid, group: FollowedGroup): boolean {
  return grid.follows.some((other) => sameGroup(other, group));
}

/** The grid made for this group: it follows nothing else. */
export function gridMadeFor(
  grids: readonly AgentsGrid[],
  group: FollowedGroup,
): AgentsGrid | undefined {
  return grids.find((grid) => grid.follows.length === 1 && isFollowing(grid, group));
}

/** Whether the agent comes to this grid without anyone picking it. */
export function isFollowedBy(grid: AgentsGrid, agent: AgentFacts | undefined): boolean {
  if (grid.id === ACTIVE_GRID_ID) return true;
  return agent !== undefined && followOf(grid, agent) !== undefined;
}

/** How an agent is in a grid: picked by hand, brought by a group, or there because it works. */
export type Membership = "picked" | "followed" | "active";

export function membershipOf(grid: AgentsGrid, id: number): Membership | null {
  if (!grid.screen.includes(id)) return null;
  if (grid.picked.includes(id)) return "picked";
  return grid.id === ACTIVE_GRID_ID ? "active" : "followed";
}

export interface GridAgents {
  ids: readonly number[];
  agents: ReadonlyMap<number, AgentFacts>;
  stateOf: StateOf;
}

/** Every grid once the agents have moved on; the same array when none changed. */
export function settleGrids(
  grids: readonly AgentsGrid[],
  world: GridAgents,
): readonly AgentsGrid[] {
  const settled = grids.map((grid) => settleGrid(grid, world));
  return settled.every((grid, index) => grid === grids[index]) ? grids : settled;
}

export function settleGrid(grid: AgentsGrid, { ids, agents, stateOf }: GridAgents): AgentsGrid {
  const isActiveGrid = grid.id === ACTIVE_GRID_ID;
  // Who launched the others stands before them.
  const leads = (id: number): number => {
    const agent = agents.get(id);
    return Number(!isActiveGrid && agent !== undefined && isCoordinator(agent));
  };
  return settleScreen(grid, ids, stateOf, {
    isFollowed: (id) => isFollowedBy(grid, agents.get(id)),
    // The first grid shows whoever works: one brought there idle is like the
    // others from its next turn on.
    staysPicked: (state) => !isActiveGrid || state === "idle",
    compare: (a, b) => leads(b) - leads(a) || compareAttention(stateOf(a), stateOf(b)),
  });
}

/** Follow a group: those of it that work or wait come at once, even taken off before. */
export function followGroup(
  grid: AgentsGrid,
  group: FollowedGroup,
  agents: GridAgents["agents"],
): AgentsGrid {
  if (isFollowing(grid, group)) return grid;
  return {
    ...grid,
    follows: [...grid.follows, group],
    removed: grid.removed.filter(({ id }) => {
      const agent = agents.get(id);
      return !agent || !inGroup(agent, group);
    }),
  };
}

/**
 * Stop following it: those it alone brings leave. One that no longer matches any
 * group may have come by another: it stays as long as the grid follows one.
 */
export function unfollowGroup(
  grid: AgentsGrid,
  group: FollowedGroup,
  agents: GridAgents["agents"],
): AgentsGrid {
  const next = { ...grid, follows: grid.follows.filter((other) => !sameGroup(other, group)) };
  const leaves = (id: number): boolean => {
    const agent = agents.get(id);
    if (next.picked.includes(id) || isFollowedBy(next, agent)) return false;
    return next.follows.length === 0 || !agent || inGroup(agent, group);
  };
  return { ...next, screen: next.screen.filter((id) => !leaves(id)) };
}

export function addAll(grid: AgentsGrid, ids: readonly number[]): AgentsGrid {
  return ids.reduce((current, id) => addToScreen(current, id), grid);
}

export function removeAll(grid: AgentsGrid, ids: readonly number[], stateOf: StateOf): AgentsGrid {
  return ids.reduce((current, id) => removeFromScreen(current, id, stateOf(id)), grid);
}

/** Put one at the place of `overId`, which moves on: the large place too, if it had it. */
export function addAt(grid: AgentsGrid, id: number, overId: number): AgentsGrid {
  return {
    ...addToScreen(grid, id, grid.screen.indexOf(overId)),
    leadId: grid.leadId === overId ? id : grid.leadId,
  };
}

/** Send one to the end, putting it there if it isn't. The large place goes to the first. */
export function moveToEnd(grid: AgentsGrid, id: number): AgentsGrid {
  if (!grid.screen.includes(id)) return addToScreen(grid, id);
  return {
    ...grid,
    screen: [...grid.screen.filter((other) => other !== id), id],
    leadId: grid.leadId === id ? null : grid.leadId,
  };
}

/**
 * Undo a change of who is in the grid and of what it follows, whatever happened
 * to it since: only what went from `before` to `after` goes back.
 */
export function revertMembers(now: AgentsGrid, before: AgentsGrid, after: AgentsGrid): AgentsGrid {
  const removedAs = (grid: AgentsGrid, id: number): string | undefined =>
    grid.removed.find((one) => one.id === id)?.state;
  const hasChanged = ({ id }: { id: number }): boolean =>
    removedAs(before, id) !== removedAs(after, id);
  const isPickedSince = (id: number): boolean =>
    now.picked.includes(id) && !after.picked.includes(id);
  // Followed again since: the one that goes back takes its place.
  const isBack = (group: FollowedGroup): boolean =>
    isFollowing(before, group) && !isFollowing(after, group);
  return {
    ...now,
    screen: revertList(
      now.screen,
      before.screen,
      after.screen.filter((id) => !isPickedSince(id)),
    ),
    picked: revertList(now.picked, before.picked, after.picked),
    follows: revertList(
      now.follows.filter((group) => !isBack(group)),
      before.follows,
      after.follows,
    ),
    removed: [
      ...now.removed.filter((one) => !hasChanged(one)),
      ...before.removed.filter(hasChanged),
    ],
  };
}

/**
 * What a grid is called while the user has not named it: what it follows, else
 * what the picked agents share. `mixed` is for those that share nothing.
 */
export function autoName(
  grid: AgentsGrid,
  agents: GridAgents["agents"],
  others: readonly AgentsGrid[],
  mixed: string,
): string {
  const name = grid.follows[0]?.name ?? sharedName(grid, agents, mixed);
  return uniqueName(
    name,
    others.filter((other) => other.id !== grid.id),
  );
}

/** A name another grid has gets a number. */
export function uniqueName(name: string, others: readonly AgentsGrid[]): string {
  const taken = new Set(others.map((other) => other.name));
  if (name === "" || !taken.has(name)) return name;
  let number = 2;
  while (taken.has(`${name} ${number}`)) number += 1;
  return `${name} ${number}`;
}

function sharedName(grid: AgentsGrid, agents: GridAgents["agents"], mixed: string): string {
  const picked = grid.picked.flatMap((id) => agents.get(id) ?? []);
  const [first] = picked;
  if (!first) return "";
  if (picked.length === 1) return first.title;
  const shared = [
    (agent: AgentFacts) => agent.missionName,
    (agent: AgentFacts) => agent.label,
    (agent: AgentFacts) => agent.projectName,
  ].find((read) => read(first) && picked.every((agent) => read(agent) === read(first)));
  return shared?.(first) ?? mixed;
}
