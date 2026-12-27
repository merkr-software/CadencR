import type { Feature } from "@/api/generated";

type Launched = Pick<Feature, "id" | "title" | "spawned_by_feature_id">;

export interface Mission {
  /** The agent that started it all, launched by nobody. */
  id: number;
  /** Null when it works alone. */
  name: string | null;
}

/**
 * The mission of each agent: the one that launched it, or the one that launched
 * that one, up to the first, and all those it brought. The first may be archived:
 * the ones it left still belong together, under the title of the oldest. Archived
 * between the first and the last, one cuts the mission in two: only the agent that
 * launched each is known, and archived ones are not in the list.
 */
export function missionsOf(features: ReadonlyMap<number, Launched>): ReadonlyMap<number, Mission> {
  const teams = new Map<number, Launched[]>();
  for (const feature of features.values()) {
    const root = rootOf(feature, features);
    const team = teams.get(root);
    if (team) team.push(feature);
    else teams.set(root, [feature]);
  }
  const missions = new Map<number, Mission>();
  for (const [id, team] of teams) {
    const oldest = team.reduce((first, one) => (one.id < first.id ? one : first));
    const name = team.length < 2 ? null : (features.get(id) ?? oldest).title;
    const mission = { id, name };
    for (const feature of team) missions.set(feature.id, mission);
  }
  return missions;
}

function rootOf(feature: Launched, features: ReadonlyMap<number, Launched>): number {
  const visited = new Set([feature.id]);
  let root = feature.id;
  let parentId = feature.spawned_by_feature_id;
  while (parentId != null && !visited.has(parentId)) {
    visited.add(parentId);
    root = parentId;
    parentId = features.get(parentId)?.spawned_by_feature_id;
  }
  return root;
}
