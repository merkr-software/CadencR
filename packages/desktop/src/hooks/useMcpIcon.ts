import { useQuery } from "@tanstack/react-query";
import { getGetMcpServerIconsQueryKey, getMcpServerIcons, type McpIcon } from "@/api/generated";
import { machineKey } from "@/api/agentRuntime";
import { mcpIconDataUrl, mcpIconQueryKey } from "@/lib/mcp-icon";
import type { McpServerScopeValue } from "@/lib/mcp-server-scope";
import { getMachineMcpServerIcons } from "@/lib/mesh/machine-api";
import { requireMachineClient } from "@/lib/mesh/machine-registry";

/** Asking again is a read of the service's disk. */
const SERVER_ICONS_STALE_MS = 15 * 60_000;
/** While the service lists the servers, which takes seconds. */
const SERVER_ICONS_POLL_MS = 2_000;
const SERVER_ICONS_RETRY_MS = 5 * 60_000;

/** A registry icon ready for an `<img>`; `undefined` while it loads and when it cannot. */
export function useMcpIconImage(src: string | undefined): string | undefined {
  const { data } = useQuery({
    queryKey: mcpIconQueryKey(src ?? ""),
    queryFn: ({ signal }) => mcpIconDataUrl(src ?? "", signal),
    enabled: src !== undefined,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    refetchOnReconnect: true,
    // Rows mount as the transcript scrolls: one failure is not asked again by each.
    retryOnMount: false,
    retry: false,
  });
  return data;
}

/**
 * The registry icons of a server a conversation calls, one request that every
 * call of that server in the project shares. The service answers at once from
 * its disk, and lists the CLI's servers behind the answer for one it lacks. A conversation of
 * another machine asks that machine: its CLI and its project are there.
 */
export function useMcpServerIcons(
  { providerId, projectId, machine, reachable }: McpServerScopeValue,
  serverName: string | undefined,
): McpIcon[] | undefined {
  const params = {
    provider_id: providerId ?? "",
    project_id: projectId ?? 0,
    server_name: serverName ?? "",
  };
  const { data } = useQuery({
    queryKey: machineKey(machine, getGetMcpServerIconsQueryKey(params)),
    queryFn: ({ signal }) =>
      machine
        ? getMachineMcpServerIcons(requireMachineClient(machine), params, signal)
        : getMcpServerIcons(params, signal),
    enabled: Boolean(reachable && providerId && projectId !== undefined && serverName),
    staleTime: SERVER_ICONS_STALE_MS,
    gcTime: SERVER_ICONS_STALE_MS,
    // Ends with the listing: a hidden conversation has no lasting poll to stand down.
    refetchInterval: ({ state }) => {
      if (state.status === "error") return SERVER_ICONS_RETRY_MS;
      return state.data?.settled === false ? SERVER_ICONS_POLL_MS : false;
    },
    // Rows mount as the transcript scrolls: one failure is not asked again by each.
    retryOnMount: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return data?.icons;
}
