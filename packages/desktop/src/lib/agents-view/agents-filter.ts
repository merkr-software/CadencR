import { z } from "zod";
import type { AttentionState } from "@/lib/sidebar-attention";
import { quoteViewValue } from "@/lib/sidebar-view-language";

const FILTER_KEYS = [
  "state",
  "mission",
  "project",
  "provider",
  "label",
  "pr",
  "origin",
  "view",
  "text",
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export const filterChipSchema = z.object({ key: z.enum(FILTER_KEYS), value: z.string().min(1) });
/** One thing to keep: `state` = "waiting", `project` = its id, `text` = words said. */
export type FilterChip = z.infer<typeof filterChipSchema>;

export const PR_STATUSES = ["failing", "ready", "open", "none"] as const;
export type PrStatus = (typeof PR_STATUSES)[number];

export const ORIGINS = ["me", "agent"] as const;
export type AgentOrigin = (typeof ORIGINS)[number];

/** The value of the `mission` filter for the agents that are in none. */
export const NO_MISSION = "none";

/** What the filter and the finder know of a conversation. */
export interface AgentFacts {
  id: number;
  title: string;
  label: string | null;
  projectId: number;
  projectName: string;
  /** The agent that started it all, launched by nobody; itself when it works alone. */
  missionId: number;
  /** Null when it works alone: it launched nobody and nobody launched it. */
  missionName: string | null;
  provider: string | null;
  state: AttentionState;
  pr: PrStatus;
  origin: AgentOrigin;
}

/** Whether it launched the others of its mission. */
export function isCoordinator({ id, missionId, missionName }: AgentFacts): boolean {
  return missionName !== null && missionId === id;
}

/**
 * Filters the facts alone can't answer: the conversations of a saved view, and
 * those whose messages contain some words. A set that hasn't loaded matches
 * nothing yet.
 */
export interface FilterSets {
  view: (viewId: string) => ReadonlySet<number> | undefined;
  text: (words: string) => ReadonlySet<number> | undefined;
}

export const NO_FILTER_SETS: FilterSets = { view: () => undefined, text: () => undefined };

function matchesChip(agent: AgentFacts, { key, value }: FilterChip, sets: FilterSets): boolean {
  switch (key) {
    case "state":
      return agent.state === value;
    case "mission":
      return value === NO_MISSION ? agent.missionName === null : String(agent.missionId) === value;
    case "project":
      return String(agent.projectId) === value;
    case "provider":
      return agent.provider === value;
    case "label":
      return agent.label === value;
    case "pr":
      return agent.pr === value;
    case "origin":
      return agent.origin === value;
    case "view":
      return sets.view(value)?.has(agent.id) ?? false;
    case "text":
      return sets.text(value)?.has(agent.id) ?? false;
  }
}

/**
 * Chips of one kind widen each other ("Codex or Claude"), chips of different
 * kinds narrow each other; every message search has to match.
 */
export function matchesChips(
  agent: AgentFacts,
  chips: readonly FilterChip[],
  sets: FilterSets,
): boolean {
  return chips.every((chip) =>
    chip.key === "text"
      ? matchesChip(agent, chip, sets)
      : chips.some((other) => other.key === chip.key && matchesChip(agent, other, sets)),
  );
}

export function sameChip(a: FilterChip, b: FilterChip): boolean {
  return a.key === b.key && a.value === b.value;
}

export function addChips(
  chips: readonly FilterChip[],
  added: readonly FilterChip[],
): readonly FilterChip[] {
  const all = [...chips];
  for (const chip of added) if (!all.some((other) => sameChip(chip, other))) all.push(chip);
  return all;
}

/** The keys a sidebar view's query can say. */
const VIEW_KEYS = ["state", "project", "provider", "label"] as const satisfies FilterKey[];
const VIEW_QUERY_KEY: Record<(typeof VIEW_KEYS)[number], string> = {
  state: "status",
  project: "project",
  provider: "provider",
  label: "label",
};

/**
 * The filter as a saved view's query (`/status:waiting /project:web-app`), so
 * the sidebar can show it too; null when a chip has no word in that language.
 */
export function viewQueryOf(
  chips: readonly FilterChip[],
  projectName: (projectId: string) => string | undefined,
): string | null {
  if (chips.length === 0) return null;
  const parts: string[] = [];
  for (const key of VIEW_KEYS) {
    const values = chips
      .filter((chip) => chip.key === key)
      .map(({ value }) => (key === "project" ? (projectName(value) ?? "") : value));
    if (values.includes("")) return null;
    if (values.length > 0) {
      parts.push(`/${VIEW_QUERY_KEY[key]}:${values.map(quoteViewValue).join("|")}`);
    }
  }
  const expressible = chips.every((chip) => VIEW_KEYS.some((key) => key === chip.key));
  return expressible ? parts.join(" ") : null;
}
