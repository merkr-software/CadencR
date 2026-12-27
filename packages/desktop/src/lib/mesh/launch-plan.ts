import type { QueryClient } from "@tanstack/react-query";
import type { PlacementSummary } from "@/api/generated";
import { resolveAutoForSend, resolveLaunchDestination } from "./launch-destination";

/**
 * Where a send runs, decided once: this machine (Auto may have chosen it,
 * with why), another machine, or that machine's launch queue.
 */
export type LaunchPlan =
  | { kind: "here"; placement?: PlacementSummary }
  | { kind: "queue"; nodeId: string }
  | { kind: "machine"; nodeId: string; placement?: PlacementSummary };

export interface LaunchPlanInput {
  featureId: number;
  projectId: number;
  /** The agent about to run, for Auto. */
  selection: { providerId?: string; modelId?: string | null } | null | undefined;
}

/** The composer's destination, Auto resolved for the agent about to run. Rejects after telling why. */
export async function planLaunch(
  queryClient: QueryClient,
  input: LaunchPlanInput,
): Promise<LaunchPlan> {
  const destination = await resolveLaunchDestination(queryClient, input.featureId, input.projectId);
  if (destination.kind !== "auto") return destination;
  const auto = await resolveAutoForSend(queryClient, {
    projectId: input.projectId,
    providerId: input.selection?.providerId,
    modelId: input.selection?.modelId,
  });
  return auto.nodeId === null
    ? { kind: "here", placement: auto.summary }
    : { kind: "machine", nodeId: auto.nodeId, placement: auto.summary };
}

/** The machine that runs the send: null for the one serving this client. */
export function executingMachine(plan: LaunchPlan): string | null {
  return plan.kind === "here" ? null : plan.nodeId;
}

type Planner = () => Promise<LaunchPlan>;

const planners = new Map<string, Planner>();
const pending = new Map<string, Promise<LaunchPlan>>();

/**
 * The conversation's composer (`wsSessionId`) says how its sends are placed;
 * a conversation that never launches elsewhere registers none (always here).
 */
export function registerLaunchPlanner(wsSessionId: string, planner: Planner): () => void {
  planners.set(wsSessionId, planner);
  return () => {
    if (planners.get(wsSessionId) === planner) planners.delete(wsSessionId);
  };
}

/**
 * This send's plan, asked once and shared: the skill wizard reads it to
 * write its flags for the machine that will run them, and the send then
 * launches exactly there (Auto is not asked twice). Null without a planner.
 */
export function sharedLaunchPlan(wsSessionId: string): Promise<LaunchPlan> | null {
  const current = pending.get(wsSessionId);
  if (current) return current;
  const planner = planners.get(wsSessionId);
  if (!planner) return null;
  const plan = planner();
  pending.set(wsSessionId, plan);
  return plan;
}

/** The send is over (sent or failed): the next one plans again. */
export function endLaunchPlan(wsSessionId: string): void {
  pending.delete(wsSessionId);
}
