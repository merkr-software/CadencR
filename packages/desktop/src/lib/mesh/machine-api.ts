import type {
  CheckoutBody,
  CloneJob,
  CloneProjectRequest,
  CreateFeatureRequest,
  CreateFeatureResponse,
  Feature,
  FeatureAgentStateResponse,
  FeaturePendingGateResponse,
  FeatureRespondGateRequest,
  FeatureRespondGateResponse,
  FeatureRowSummaryResponse,
  FeatureSetting,
  FeaturesSuccessResponse,
  GetFeatureAgentStateParams,
  GitSuccessResponse,
  Project,
} from "@/api/generated";
import { z } from "zod";
import { isNotFound } from "@/lib/api-errors";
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

/** The project with this origin identity there, or null when it has none (`404`). */
export async function findMachineProjectByOrigin(
  client: MachineClient,
  identity: string,
  signal?: AbortSignal,
): Promise<Project | null> {
  try {
    return await client.get<Project>("/api/projects/by-origin", { params: { identity }, signal });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export function startMachineClone(
  client: MachineClient,
  body: CloneProjectRequest,
  signal?: AbortSignal,
) {
  return client.post<CloneJob>("/api/projects/clone", body, { signal });
}

export function getMachineCloneJob(client: MachineClient, jobId: string, signal?: AbortSignal) {
  return client.get<CloneJob>(`/api/projects/clone-jobs/${jobId}`, { signal });
}

export function cancelMachineClone(client: MachineClient, jobId: string) {
  return client.delete<CloneJob>(`/api/projects/clone-jobs/${jobId}`);
}

export function createMachineFeature(
  client: MachineClient,
  body: CreateFeatureRequest,
  signal?: AbortSignal,
) {
  return client.post<CreateFeatureResponse>("/api/features", body, { signal });
}

export function checkoutMachineBranch(
  client: MachineClient,
  body: CheckoutBody,
  signal?: AbortSignal,
) {
  return client.post<GitSuccessResponse>("/api/git/checkout", body, { signal });
}

export function getMachineFeature(client: MachineClient, featureId: number, signal?: AbortSignal) {
  return client.get<Feature>(`/api/features/${featureId}`, { signal });
}

export function deleteMachineFeature(client: MachineClient, featureId: number) {
  return client.delete<FeaturesSuccessResponse>(`/api/features/${featureId}`);
}

/** The conversation's open gate there, or null when none is open (`404`, the documented answer). */
export async function getMachinePendingGate(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
): Promise<FeaturePendingGateResponse | null> {
  try {
    return await client.get<FeaturePendingGateResponse>(`/api/features/${featureId}/pending-gate`, {
      signal,
    });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export function respondMachineGate(
  client: MachineClient,
  featureId: number,
  body: FeatureRespondGateRequest,
) {
  return client.post<FeatureRespondGateResponse>(`/api/features/${featureId}/respond-gate`, body);
}

export function setMachineFeatureSetting(
  client: MachineClient,
  featureId: number,
  key: string,
  value: string,
) {
  return client.put<FeaturesSuccessResponse>(`/api/features/${featureId}/settings`, { key, value });
}

/** The conversation's settings there, as `{key, value}` rows. */
export function getMachineFeatureSettings(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
) {
  return client.get<FeatureSetting[]>(`/api/features/${featureId}/settings`, { signal });
}
