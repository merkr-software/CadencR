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
  FeatureRowDetailsResponse,
  FeaturesSuccessResponse,
  GetFeatureAgentStateParams,
  GitSuccessResponse,
  GetMcpServerIconsParams,
  McpServerIcons,
  Project,
  RemoteFollow,
} from "@/api/generated";
import { z } from "zod";
import { isForbidden, isNotFound } from "@/lib/api-errors";
import type { MachineClient } from "./machine-client";

const optionalText = z.string().nullish();

/**
 * Another machine's project, which may come from another Cadencr version:
 * every field this client reads is checked, with its type, and nothing else
 * is kept. The result is a `Project` without a cast.
 */
const machineProjectSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  path: z.string(),
  created_at: z.string(),
  path_missing: z.boolean().default(false),
  origin_identity: optionalText,
  origin_url: optionalText,
  branch_prefix: optionalText,
}) satisfies z.ZodType<Project>;

/** Another machine's conversation, as [`machineProjectSchema`]: checked field by field. */
const machineFeatureSchema = z.object({
  id: z.number().int(),
  uuid: z.string().min(1),
  project_id: z.number().int(),
  title: z.string(),
  status: z.enum(["active", "archived"]),
  type: z.string(),
  created_at: z.string(),
  is_pinned: z.boolean().default(false),
  label: optionalText,
  last_activity_at: optionalText,
  runtime_provider: optionalText,
  model_session: optionalText,
  permission_mode: optionalText,
  access_mode: optionalText,
  thinking_effort: optionalText,
  profile: optionalText,
  spawn_link_type: optionalText,
  spawned_by_feature_id: z.number().int().nullish(),
  content_compacted_at: optionalText,
}) satisfies z.ZodType<Feature>;

/** The registry icons of a machine's MCP server, as [`machineProjectSchema`]: checked. */
const machineMcpServerIconsSchema = z.object({
  settled: z.boolean(),
  icons: z.array(z.object({ src: z.string(), theme: z.enum(["light", "dark"]).nullish() })),
}) satisfies z.ZodType<McpServerIcons>;

export const machineProjectsSchema = z.array(machineProjectSchema);
export const machineFeaturesSchema = z.array(machineFeatureSchema);

/**
 * The reads this client makes on another machine, with the generated
 * client's paths and types: the same API, another base URL and token.
 */
export async function listMachineProjects(
  client: MachineClient,
  signal?: AbortSignal,
): Promise<Project[]> {
  const data = await client.get<unknown>("/api/projects", { signal });
  return machineProjectsSchema.parse(data);
}

/** Every active conversation of the machine, all projects, in one request. */
export async function listMachineActiveFeatures(
  client: MachineClient,
  signal?: AbortSignal,
): Promise<Feature[]> {
  const data = await client.get<unknown>("/api/features/active", { signal });
  return machineFeaturesSchema.parse(data);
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

/** Null from a machine whose Cadencr is too old to answer it. */
export async function getMachineFeatureRowDetails(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
): Promise<FeatureRowDetailsResponse | null> {
  try {
    return await client.get<FeatureRowDetailsResponse>(`/api/features/${featureId}/row-details`, {
      signal,
    });
  } catch (error) {
    if (isNotFound(error) || isForbidden(error)) return null;
    throw error;
  }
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

/** The conversation a create under `launchKey` made there (`FEATURE_LAUNCH_KEY_UNKNOWN` when none). */
export function getMachineFeatureByLaunchKey(client: MachineClient, launchKey: string) {
  return client.get<Feature>(`/api/features/by-launch-key/${encodeURIComponent(launchKey)}`);
}

/**
 * Delete what a create under `launchKey` made there, only while nobody sent a
 * prompt in it (`409 FEATURE_LAUNCH_IN_USE`; `404 FEATURE_LAUNCH_KEY_UNKNOWN` when it made none).
 */
export function discardMachineLaunch(client: MachineClient, launchKey: string) {
  return client.delete<FeaturesSuccessResponse>(
    `/api/features/by-launch-key/${encodeURIComponent(launchKey)}`,
  );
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

/** The registry icons of the MCP servers `provider_id` lists in a project there. */
export async function getMachineMcpServerIcons(
  client: MachineClient,
  params: GetMcpServerIconsParams,
  signal?: AbortSignal,
): Promise<McpServerIcons> {
  const data = await client.get<unknown>("/api/agent-extensions/mcp/icons", {
    params: { ...params },
    signal,
  });
  return machineMcpServerIconsSchema.parse(data);
}

/** What conversation `featureId` there follows on other machines. */
export function listMachineRemoteFollows(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
) {
  return client.get<RemoteFollow[]>(`/api/features/${featureId}/remote-follows`, { signal });
}

/** The conversation's settings there, as `{key, value}` rows. */
export function getMachineFeatureSettings(
  client: MachineClient,
  featureId: number,
  signal?: AbortSignal,
) {
  return client.get<FeatureSetting[]>(`/api/features/${featureId}/settings`, { signal });
}
