import { z } from "zod";
import { foldText, queryTokens } from "@/lib/command-palette/palette-score";
import {
  filterChipSchema,
  matchesChips,
  NO_FILTER_SETS,
  type AgentFacts,
  type FilterChip,
} from "./agents-filter";

/**
 * Agents named by what they have in common: a mission, a project, a state, or
 * any search. A grid that follows a group gets its next agents by itself.
 */
export const followedGroupSchema = z.object({
  /** As it read when it was followed, for when what it names is gone. */
  name: z.string(),
  chips: z.array(filterChipSchema),
  /** Words of the title, the label, the project or the mission; empty for none. */
  words: z.string(),
});

export type FollowedGroup = Readonly<z.infer<typeof followedGroupSchema>>;

export function groupOf(name: string, ...chips: FilterChip[]): FollowedGroup {
  return { name, chips, words: "" };
}

export function projectGroup({ id, name }: { id: number; name: string }): FollowedGroup {
  return groupOf(name, { key: "project", value: String(id) });
}

export function missionGroup({ id, name }: { id: number; name: string | null }): FollowedGroup {
  return groupOf(name ?? "", { key: "mission", value: String(id) });
}

export function inGroup(agent: AgentFacts, { chips, words }: FollowedGroup): boolean {
  if (!matchesChips(agent, chips, NO_FILTER_SETS)) return false;
  if (words === "") return true;
  const text = foldText(
    [agent.title, agent.label, agent.projectName, agent.missionName].filter(Boolean).join("\n"),
  );
  return queryTokens(words).every((token) => text.includes(token));
}

/** Two groups with the same key hold the same agents, whatever their names. */
export function groupKey({ chips, words }: FollowedGroup): string {
  const values = chips.map((chip) => `${chip.key}:${chip.value}`).sort();
  return JSON.stringify([values, queryTokens(words)]);
}

export function sameGroup(a: FollowedGroup, b: FollowedGroup): boolean {
  return groupKey(a) === groupKey(b);
}

/**
 * Whether following it can bring someone: agents at rest come to no grid by
 * themselves.
 */
export function bringsAgents({ chips }: FollowedGroup): boolean {
  const states = chips.filter((chip) => chip.key === "state");
  return states.length === 0 || states.some((chip) => chip.value !== "idle");
}
