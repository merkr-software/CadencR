import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { customInstance } from "./client";
import { AGENT_TYPES, type AgentTypeSetting } from "../shared/models";
import type { AccessMode } from "@/types/access-mode";
import type { PermissionMode } from "@/types/permission-mode";
import type {
  GetAgentCatalogParams,
  ModelCatalogEntry,
  ProviderCatalogResponseEntry,
  ProviderModeAccent,
  ProviderOrigin,
  ReadOnlyGuarantee,
  UpsertCustomModelRequest,
} from "./generated";
import { getGetAgentSelectionQueryKey } from "./generated";
import { agentCatalogKey } from "@/lib/workspace-provider";
import { setProviderCatalogMetadata } from "@/lib/provider-catalog-registry";
import {
  validateHostCapabilityFields,
  type ProviderHostCapabilityFields,
} from "@/lib/provider-host-capabilities";
import { withProviderDefault } from "@/lib/provider-model-aliases";
import { PROVIDER_IDS } from "@/lib/providers";
import { invalidateExtensionInventories } from "@/lib/agent-extensions";
import { requireMachineClient } from "@/lib/mesh/machine-registry";

/** Where a provider's models are loaded on demand: a folder, on this machine or another one. */
export interface ModelDiscovery {
  cwd?: string;
  machine?: string;
}

export type RuntimeModelOption = {
  [Key in keyof ModelCatalogEntry]: Exclude<ModelCatalogEntry[Key], null>;
} & { discovery?: ModelDiscovery; providerDefault?: boolean };

export interface RuntimeProviderOption extends ProviderHostCapabilityFields {
  id: string;
  label: string;
  status: "available" | "unavailable" | "coming_soon";
  origin: ProviderOrigin;
  status_message?: string;
  /** Set when `models` is the last known catalog because refreshing it failed; says why. */
  refresh_error?: string;
  icon_data?: string;
  models: RuntimeModelOption[];
  modes?: RuntimeProviderModeOption[];
  access_modes?: RuntimeProviderAccessModeOption[];
  default_model: string | null;
  profile_capability?: ProviderCatalogResponseEntry["profile_capability"];
  /** Mid-turn prompts are delivered into the running turn and acknowledged. */
  steering_acknowledged?: boolean;
  /** What keeps a session started read-only from writing; unset when unknown. */
  read_only?: ReadOnlyGuarantee | null;
}

export interface RuntimeProviderModeOption {
  id: PermissionMode;
  label: string;
  description?: string;
  accent?: ProviderModeAccent;
}

export interface RuntimeProviderAccessModeOption {
  id: AccessMode;
  label: string;
  description?: string;
}

export interface AgentCatalog {
  default_provider: string;
  providers: RuntimeProviderOption[];
}

export interface AgentProfileOption {
  id: string;
  label: string;
  description?: string;
  is_default: boolean;
}

export interface AgentProfilesResponse {
  provider: string;
  active_profile: string | null;
  default_profile: string | null;
  profiles: AgentProfileOption[];
}

export type ProviderSettings = Record<AgentTypeSetting, string>;

interface ProviderMutationCallbacks<TVariables> {
  onSuccess?: (_data: unknown, variables: TVariables) => void;
  onError?: (_error: unknown, variables: TVariables) => void;
}

function defaultProviderSettings(): ProviderSettings {
  return Object.fromEntries(AGENT_TYPES.map((agentType) => [agentType, ""])) as ProviderSettings;
}

interface QueryExtras {
  enabled?: boolean;
  subscribed?: boolean;
  staleTime?: number;
  cwd?: string;
  provider?: string;
  profile?: string;
  /**
   * Another machine of the mesh (its node id) to ask instead of this one: a
   * conversation running there picks among its agents, models and profiles.
   */
  machine?: string;
}

/** A GET on this machine's service, or on another machine through its client. */
function getOn<T>(
  machine: string | undefined,
  url: string,
  params: Record<string, unknown> | undefined,
): Promise<T> {
  if (machine) return requireMachineClient(machine).get<T>(url, { params });
  return customInstance<T>({ method: "GET", url, params });
}

/** Another machine's answers are cached apart: its catalog is not this machine's. */
export function machineKey(
  machine: string | undefined,
  key: readonly unknown[],
): readonly unknown[] {
  return machine ? ["mesh", machine, ...key] : key;
}

function readQueryExtras(arg: boolean | QueryExtras | undefined): QueryExtras {
  if (arg === undefined) return {};
  if (typeof arg === "boolean") return { enabled: arg };
  return arg;
}

// Cache slow probes by workspace and profile.
const AGENT_CATALOG_STALE_MS = 10 * 60_000;
// A provider serving its last known catalog retries the refresh on the backend
// within 30s. Poll at that pace while one does (focus and reconnect never
// refetch, and the picker mounts no new observer), so the notice goes away once
// the refresh recovers.
const AGENT_CATALOG_LAST_KNOWN_POLL_MS = 30_000;
const AGENT_CATALOG_GC_MS = 30 * 60_000;

function servesLastKnownCatalog(catalog: AgentCatalog | undefined): boolean {
  return catalog?.providers.some((provider) => provider.refresh_error) ?? false;
}

/** The catalog of this machine, or of another one (`machine`, its node id). */
export async function fetchAgentCatalog(
  params?: GetAgentCatalogParams,
  machine?: string,
): Promise<AgentCatalog> {
  const catalog = await getOn<AgentCatalog>(machine, "/api/agent-catalog", params);
  return {
    ...catalog,
    providers: catalog.providers.map((raw) =>
      withProviderDefault(validateHostCapabilityFields(raw), params?.cwd, machine),
    ),
  };
}

type CatalogScope = Pick<QueryExtras, "cwd" | "provider" | "profile" | "machine">;

/** The agent catalog query, shared by its hook and by reads outside React. */
export function agentCatalogQueryOptions({ cwd, provider, profile, machine }: CatalogScope = {}) {
  // The Claude model probe is profile-dependent (Bedrock/Vertex expose
  // different model ids), so `profile` is part of the cache key — switching the
  // prompt-area profile selector refetches the catalog for that profile rather
  // than serving the active profile's stale models.
  return queryOptions({
    queryKey: machineKey(machine, agentCatalogKey(cwd, provider, profile)),
    queryFn: () =>
      fetchAgentCatalog(
        cwd || provider || profile
          ? {
              ...(cwd ? { cwd } : {}),
              ...(provider ? { provider } : {}),
              ...(profile ? { profile } : {}),
            }
          : undefined,
        machine,
      ),
    staleTime: (catalogQuery) =>
      servesLastKnownCatalog(catalogQuery.state.data)
        ? AGENT_CATALOG_LAST_KNOWN_POLL_MS
        : AGENT_CATALOG_STALE_MS,
    refetchInterval: (catalogQuery) =>
      servesLastKnownCatalog(catalogQuery.state.data) ? AGENT_CATALOG_LAST_KNOWN_POLL_MS : false,
    gcTime: AGENT_CATALOG_GC_MS,
  });
}

export function useAgentCatalog(extras?: QueryExtras) {
  const { cwd, provider, profile, machine, ...queryExtras } = extras ?? {};
  const query = useQuery({
    ...agentCatalogQueryOptions({ cwd, provider, profile, machine }),
    ...queryExtras,
  });
  // Also runs for a hydrated cache hit, where `queryFn` may not execute.
  // Only this machine's catalog describes the providers this client runs.
  // Skip reading `query.data` when disabled/unsubscribed so dormant callers
  // (e.g. inactive composers) stay untracked and avoid redundant metadata sync.
  const active = !machine && queryExtras.enabled !== false && queryExtras.subscribed !== false;
  const catalogProviders = active ? query.data?.providers : undefined;
  useEffect(() => {
    if (catalogProviders) setProviderCatalogMetadata(catalogProviders);
  }, [catalogProviders]);
  return query;
}

/** A provider's profiles query, shared by its hook and by reads outside React. */
export function agentProfilesQueryOptions(provider: string, cwd?: string, machine?: string) {
  return queryOptions({
    queryKey: machineKey(machine, ["agent-profiles", provider, cwd ?? null]),
    queryFn: () =>
      getOn<AgentProfilesResponse>(machine, "/api/agent-profiles", {
        provider,
        ...(cwd ? { cwd } : {}),
      }),
  });
}

export function useAgentProfiles(provider: string | undefined, cwd?: string, machine?: string) {
  return useQuery({
    ...agentProfilesQueryOptions(provider ?? "", cwd, machine),
    enabled: provider != null,
  });
}

export function useGetWorkspaceProviderSettings(arg: boolean | QueryExtras = true) {
  const { enabled = true, staleTime } = readQueryExtras(arg);
  return useQuery({
    queryKey: ["workspace", "provider-settings"],
    queryFn: async () => {
      const data = await customInstance<ProviderSettings>({
        method: "GET",
        url: "/api/workspace/provider-settings",
      });
      return { ...defaultProviderSettings(), ...data };
    },
    enabled,
    staleTime,
  });
}

export function useSetWorkspaceProviderSetting(
  callbacks?: ProviderMutationCallbacks<{ agentType: AgentTypeSetting; providerId: string }>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ agentType, providerId }: { agentType: AgentTypeSetting; providerId: string }) =>
      customInstance<{ value: string }>({
        method: "PUT",
        url: "/api/workspace/provider-settings",
        data: { agent_type: agentType, provider_id: providerId },
      }),
    onSuccess: async (data, variables) => {
      await queryClient.invalidateQueries({ queryKey: ["workspace", "provider-settings"] });
      callbacks?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => callbacks?.onError?.(error, variables),
  });
}

// ---------------------------------------------------------------------------
// Claude Code profiles & custom models
// ---------------------------------------------------------------------------

export { DEFAULT_CLAUDE_PROFILE_NAME } from "@/lib/claude-profiles";

export interface ClaudeCodeProfile {
  name: string;
  label?: string;
  env: Record<string, string>;
}

export interface ClaudeCodeProfilesResponse {
  profiles: ClaudeCodeProfile[];
  active: string;
}

export interface ClaudeCodeCustomModelsResponse {
  models: RuntimeModelOption[];
}

export function useClaudeCodeProfiles(arg: boolean | QueryExtras = true) {
  const { enabled = true, staleTime } = readQueryExtras(arg);
  return useQuery({
    queryKey: ["claude-code", "profiles"],
    queryFn: () =>
      customInstance<ClaudeCodeProfilesResponse>({
        method: "GET",
        url: "/api/claude-code/profiles",
      }),
    enabled,
    staleTime,
  });
}

// The active profile's env feeds the Claude model probe, so the agent catalog
// (and the model picker built from it) is profile-dependent — under Bedrock /
// Vertex even the model ids change. Any profile mutation that can alter the
// active env therefore invalidates the catalog so the picker refetches the
// right models, not just the profiles list. The env can also move Claude
// Code's config dir, so the skills and MCP servers it reports re-list too.
async function invalidateProfilesAndCatalog(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["claude-code", "profiles"] }),
    queryClient.invalidateQueries({ queryKey: ["agent-profiles", PROVIDER_IDS.CLAUDE_CODE] }),
    queryClient.invalidateQueries({ queryKey: ["agent-catalog"] }),
    queryClient.invalidateQueries({ queryKey: getGetAgentSelectionQueryKey() }),
    invalidateExtensionInventories(queryClient),
  ]);
}

export function useUpsertClaudeCodeProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, env }: { name: string; env: Record<string, string> }) =>
      customInstance<ClaudeCodeProfile>({
        method: "PUT",
        url: `/api/claude-code/profiles/${encodeURIComponent(name)}`,
        data: { env },
      }),
    onSuccess: () => invalidateProfilesAndCatalog(queryClient),
  });
}

export function useDeleteClaudeCodeProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name }: { name: string }) =>
      customInstance<{ ok: boolean }>({
        method: "DELETE",
        url: `/api/claude-code/profiles/${encodeURIComponent(name)}`,
      }),
    onSuccess: () => invalidateProfilesAndCatalog(queryClient),
  });
}

export function useSetActiveClaudeCodeProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name }: { name: string }) =>
      customInstance<{ ok: boolean }>({
        method: "PUT",
        url: "/api/claude-code/profiles/active",
        data: { name },
      }),
    onSuccess: () => invalidateProfilesAndCatalog(queryClient),
  });
}

export function useClaudeCodeCustomModels() {
  return useQuery({
    queryKey: ["claude-code", "custom-models"],
    queryFn: () =>
      customInstance<ClaudeCodeCustomModelsResponse>({
        method: "GET",
        url: "/api/claude-code/custom-models",
      }),
  });
}

export function useUpsertClaudeCodeCustomModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ modelId, data }: { modelId: string; data: UpsertCustomModelRequest }) =>
      customInstance<RuntimeModelOption>({
        method: "PUT",
        url: `/api/claude-code/custom-models/${encodeURIComponent(modelId)}`,
        data,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["claude-code", "custom-models"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-catalog"] }),
        queryClient.invalidateQueries({ queryKey: getGetAgentSelectionQueryKey() }),
      ]);
    },
  });
}

export function useDeleteClaudeCodeCustomModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ modelId }: { modelId: string }) =>
      customInstance<{ ok: boolean }>({
        method: "DELETE",
        url: `/api/claude-code/custom-models/${encodeURIComponent(modelId)}`,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["claude-code", "custom-models"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-catalog"] }),
        queryClient.invalidateQueries({ queryKey: getGetAgentSelectionQueryKey() }),
      ]);
    },
  });
}

export function useGetFeatureProviderSettings(
  featureId: number,
  arg: boolean | QueryExtras = true,
) {
  const { enabled = true, staleTime } = readQueryExtras(arg);
  return useQuery({
    queryKey: ["features", "provider-settings", featureId],
    queryFn: () =>
      customInstance<ProviderSettings>({
        method: "GET",
        url: `/api/features/${featureId}/provider-settings`,
      }),
    enabled,
    staleTime,
  });
}

export function useSetFeatureProviderSetting(
  callbacks?: ProviderMutationCallbacks<{
    featureId: number;
    providerType: AgentTypeSetting;
    provider: string;
  }>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      featureId,
      providerType,
      provider,
    }: {
      featureId: number;
      providerType: AgentTypeSetting;
      provider: string;
    }) =>
      customInstance<{ success: boolean }>({
        method: "PUT",
        url: `/api/features/${featureId}/provider-settings`,
        data: { provider_type: providerType, provider },
      }),
    onSuccess: async (data, variables) => {
      await queryClient.invalidateQueries({
        queryKey: ["features", "provider-settings", variables.featureId],
      });
      callbacks?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => callbacks?.onError?.(error, variables),
  });
}
