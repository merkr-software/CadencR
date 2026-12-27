import { NO_MISSION, type AgentFacts, type FilterChip } from "./agents-filter";
import {
  ACTIVE_GRID_ID,
  gridMadeFor,
  isBlankGrid,
  newGrid,
  settleGrid,
  type AgentsGrid,
  type GridAgents,
  type GridSeed,
} from "./agents-grid";
import { groupOf, missionGroup, projectGroup, type FollowedGroup } from "./followed-group";

type IdeaKind = "mission" | "calling" | "unread" | "project" | "alone" | "copy";

/** A grid ready to start from. */
export interface GridIdea {
  kind: IdeaKind;
  name: string;
  seed: GridSeed;
  /** The grid as it would be now. */
  preview: AgentsGrid;
}

export interface IdeasInput extends GridAgents {
  facts: readonly AgentFacts[];
  grids: readonly AgentsGrid[];
  /** The grid to fill, and the one shown before it. */
  gridId: number;
  previousGridId: number;
  /** What the groups without a name of their own are called. */
  names: Record<"calling" | "unread" | "alone", string>;
}

const MAX_MISSIONS = 2;
const MAX_PROJECTS = 2;
/** Fewer than this in a project: clicking them is as quick. */
const MIN_PROJECT_AGENTS = 2;
/** With two at work, sharing the screen reads better than one large. */
const MIN_LEAD_TEAM = 2;

/** An idea that follows one group, whose name it takes. */
interface FollowIdea {
  kind: IdeaKind;
  group: FollowedGroup;
  look?: GridSeed;
}

/**
 * Grids the user may want now: a mission, who waits, what to read, a project,
 * the agents outside missions, a copy of the last grid. Only those that would
 * hold someone, and that no other grid already is.
 */
export function proposeGrids(input: IdeasInput): readonly GridIdea[] {
  const { grids, gridId, names } = input;
  const others = grids.filter((grid) => grid.id !== gridId);
  const missions = missionIdeas(input);
  const followed: readonly FollowIdea[] = [
    ...missions,
    { kind: "calling", group: groupOf(names.calling, state("waiting"), state("failed")) },
    {
      kind: "unread",
      group: groupOf(names.unread, state("unread")),
      look: { layout: "columns" },
    },
    ...projectIdeas(input),
  ];
  // Without a mission, every agent would be outside.
  const outside: readonly FollowIdea[] =
    missions.length === 0
      ? []
      : [{ kind: "alone", group: groupOf(names.alone, { key: "mission", value: NO_MISSION }) }];
  const ideas = [...followed, ...outside]
    .filter(({ group }) => !gridMadeFor(others, group))
    .map(({ kind, group, look }) => ({
      kind,
      name: group.name,
      seed: { ...look, follows: [group] },
    }));
  return [...ideas, ...copyIdea(input, others)]
    .map((idea) => ({ ...idea, preview: settleGrid(newGrid(gridId, idea.seed), input) }))
    .filter(({ preview }) => preview.screen.length > 0);
}

function state(value: AgentFacts["state"]): FilterChip {
  return { key: "state", value };
}

/** The missions with the most agents at work, the coordinator in the large place. */
function missionIdeas({ facts, agents }: IdeasInput): FollowIdea[] {
  const names = new Map(facts.map((agent) => [agent.missionId, agent.missionName]));
  return busiest(facts, (agent) => (agent.missionName === null ? null : agent.missionId))
    .slice(0, MAX_MISSIONS)
    .map(([id, count]) => {
      const lead = agents.has(id) ? [id] : [];
      const isLarge = lead.length > 0 && count > MIN_LEAD_TEAM;
      return {
        kind: "mission",
        group: missionGroup({ id, name: names.get(id) ?? null }),
        look: {
          picked: lead,
          screen: lead,
          ...(isLarge && { layout: "lead" as const, leadId: id }),
        },
      };
    });
}

function projectIdeas({ facts }: IdeasInput): FollowIdea[] {
  const names = new Map(facts.map((agent) => [agent.projectId, agent.projectName]));
  // With a single project, the first grid is already it.
  if (names.size < 2) return [];
  return busiest(facts, (agent) => agent.projectId)
    .filter(([, count]) => count >= MIN_PROJECT_AGENTS)
    .slice(0, MAX_PROJECTS)
    .map(([id]) => ({
      kind: "project",
      group: projectGroup({ id, name: names.get(id) ?? "" }),
    }));
}

/** The groups that have agents at work or waiting, those with the most first. */
function busiest(
  facts: readonly AgentFacts[],
  idOf: (agent: AgentFacts) => number | null,
): [id: number, count: number][] {
  const counts = new Map<number, number>();
  for (const agent of facts) {
    const id = agent.state === "idle" ? null : idOf(agent);
    if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].sort(([a, countA], [b, countB]) => countB - countA || b - a);
}

/** The grid the user comes from, to change it without losing it. */
function copyIdea(
  { previousGridId }: IdeasInput,
  others: readonly AgentsGrid[],
): Omit<GridIdea, "preview">[] {
  const own = others.filter((grid) => grid.id !== ACTIVE_GRID_ID && !isBlankGrid(grid));
  const model = own.find((grid) => grid.id === previousGridId) ?? own[0];
  if (!model) return [];
  const { id: _id, name, isAutoNamed: _isAutoNamed, ...seed } = model;
  return [{ kind: "copy", name, seed }];
}
