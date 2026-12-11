import type {
  Feature,
  FeatureAgentStateResponse,
  FeatureRowSummaryResponse,
  GetFeatureAgentStateParams,
  Project,
} from "@/api/generated";
import { z } from "zod";
import type { MachineClient } from "./machine-client";

/**
 * The fields the sidebar reads of another machine's lists, which may come
 * from another Cadencr version; the rest of each record rides along unchecked.
 */
export const machineProjectsSchema = z.array(
  z.object({ id: z.number(), name: z.string(), path: z.string() }).passthrough(),
);
export const machineFeaturesSchema = z.array(
  z
    .object({
      id: z.number(),
      uuid: z.string(),
      project_id: z.number(),
      title: z.string(),
      status: z.string(),
    })
    .passthrough(),
);

/**
 * The reads this client makes on another machine, with the generated
 * client's paths and types: the same API, another base URL and token.
 */
export async function listMachineProjects(
  client: MachineClient,
  signal?: AbortSignal,
): Promise<Project[]> {
  const data = await client.get<unknown>("/api/projects", { signal });
  // The fields the sidebar keys and shows are checked; the record is the generated type.
  return machineProjectsSchema.parse(data) as unknown as Project[];
}

/** Every active conversation of the machine, all projects, in one request. */
export async function listMachineActiveFeatures(
  client: MachineClient,
  signal?: AbortSignal,
): Promise<Feature[]> {
  const data = await client.get<unknown>("/api/features/active", { signal });
  return machineFeaturesSchema.parse(data) as unknown as Feature[];
}

export function getMachineFeatureRowSummary(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
) {
  return client.get<FeatureRowSummaryResponse>(`/api/features/${featureId}/row-summary`, {
    signal,
  });
}

export function getMachineFeatureAgentState(
  client: MachineClient,
  featureId: number,
  params?: GetFeatureAgentStateParams,
  signal?: AbortSignal,
) {
  return client.get<FeatureAgentStateResponse>(`/api/features/${featureId}/agent-state`, {
    params: params as Record<string, unknown> | undefined,
    signal,
  });
}
