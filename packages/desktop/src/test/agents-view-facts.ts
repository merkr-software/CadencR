import type { AttentionState } from "@/lib/sidebar-attention";
import type { AgentFacts, FilterChip } from "@/lib/agents-view/agents-filter";
import type { GridAgents } from "@/lib/agents-view/agents-grid";

/** Test data shared by the tests of the grids. */

export function agent(id: number, overrides: Partial<AgentFacts> = {}): AgentFacts {
  return {
    id,
    title: `Agent ${id}`,
    label: null,
    projectId: 1,
    projectName: "Shop",
    missionId: id,
    missionName: null,
    provider: "claude_code",
    state: "working",
    pr: "none",
    origin: "me",
    ...overrides,
  };
}

export const chip = (key: FilterChip["key"], value: string): FilterChip => ({ key, value });

export function world(facts: readonly AgentFacts[]): GridAgents & { facts: readonly AgentFacts[] } {
  const agents = new Map(facts.map((one) => [one.id, one]));
  const stateOf = (id: number): AttentionState => agents.get(id)?.state ?? "idle";
  return { facts, agents, ids: facts.map(({ id }) => id), stateOf };
}
