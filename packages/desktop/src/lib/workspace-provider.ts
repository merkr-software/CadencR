import type { AgentCatalog, RuntimeProviderOption } from "@/api/agentRuntime";
import { queryClient } from "./queryClient";

export function agentCatalogKey(cwd?: string | null, provider?: string, profile?: string) {
  return ["agent-catalog", cwd ?? null, provider ?? null, profile ?? null] as const;
}

/** Pre-init chip replay runs outside React. Read the same base catalog as
 * the workspace, never the last response published by a different project. */
export function workspaceProvider(cwd: string | null, providerId: string) {
  if (!cwd) return undefined;
  return queryClient
    .getQueryData<AgentCatalog>(agentCatalogKey(cwd))
    ?.providers.find(({ id }) => id === providerId);
}

export type BoundModes = Pick<RuntimeProviderOption, "id" | "modes" | "access_modes">;

/** Capture the installed provider's workspace controls on runtime readiness.
 * The view may unmount while the session and its original mappings live on. */
export function bindWorkspaceModes(cwd: string | null, providerId?: string): BoundModes | null {
  const provider = providerId ? workspaceProvider(cwd, providerId) : undefined;
  if (provider?.origin !== "installed_local" || provider.status !== "available") return null;
  const { id, modes, access_modes } = provider;
  return { id, modes, access_modes };
}
