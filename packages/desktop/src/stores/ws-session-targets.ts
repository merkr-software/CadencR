import type { QueryFunction } from "@tanstack/react-query";
import {
  getFeatureAgentState,
  type FeatureAgentStateResponse,
  type GetFeatureAgentStateParams,
} from "@/api/generated";
import { rememberServedImageSizes } from "@/components/markdown-image-size";
import { getMachineFeatureAgentState } from "@/lib/mesh/machine-api";
import { getMachineClient, requireMachineClient } from "@/lib/mesh/machine-registry";
import type { WebSocketFactory } from "@/lib/ws-connection";
import { getWsProtocols, getWsUrl } from "@/lib/ws-url";

/**
 * Where a ws-session entry lives. Local conversations use the service this
 * client runs beside (`ws-feature-<id>` keys); a conversation of another
 * machine of the mesh is keyed `ws-remote-<nodeId>-<featureId>`, so its
 * socket and its history reads go to that machine with that machine's ids.
 */
const REMOTE_SESSION_PATTERN = /^ws-remote-(.+)-(\d+)$/;

export function remoteSessionId(nodeId: string, featureId: number): string {
  return `ws-remote-${nodeId}-${featureId}`;
}

/** The machine a session belongs to, or null for this machine. */
export function remoteSessionNode(sessionId: string): string | null {
  return REMOTE_SESSION_PATTERN.exec(sessionId)?.[1] ?? null;
}

export function isRemoteSessionId(sessionId: string): boolean {
  return remoteSessionNode(sessionId) !== null;
}

export interface SessionSocketTarget {
  url: string;
  protocols: string[];
  /** Another machine's socket, as the desktop shell opens it; a browser's own otherwise. */
  createSocket?: WebSocketFactory;
  /**
   * Only this machine's sockets report to the connection banner: a peer going
   * offline is shown on its rows and its conversation, not as this client offline.
   */
  statusChannel?: "session";
}

/** The socket of a session, or null while its machine has no client (offline, revoked). */
export function sessionSocketTarget(sessionId: string): SessionSocketTarget | null {
  const nodeId = remoteSessionNode(sessionId);
  if (nodeId === null) {
    return { url: getWsUrl(), protocols: getWsProtocols(), statusChannel: "session" };
  }
  return getMachineClient(nodeId)?.socket() ?? null;
}

/** A history read of the session, on the machine that holds it. */
export async function fetchSessionAgentState(
  sessionId: string,
  featureId: number,
  params: GetFeatureAgentStateParams,
): Promise<FeatureAgentStateResponse> {
  const nodeId = remoteSessionNode(sessionId);
  if (nodeId !== null) return readOnMachine(nodeId, featureId, params);
  const state = await getFeatureAgentState(featureId, params);
  rememberServedImageSizes(featureId, state.imageSizes);
  return state;
}

async function readOnMachine(
  nodeId: string,
  featureId: number,
  params: GetFeatureAgentStateParams,
  signal?: AbortSignal,
): Promise<FeatureAgentStateResponse> {
  return getMachineFeatureAgentState(requireMachineClient(nodeId), featureId, params, signal);
}

/**
 * What a history query of the session reads in place of the generated
 * client's defaults: nothing for this machine (its key and fetch, so a
 * preloaded snapshot is found), the session's machine otherwise, under a key
 * scoped to it so two machines' feature ids never share a cache entry.
 */
export function sessionAgentStateQuery(
  sessionId: string,
  featureId: number,
  params: GetFeatureAgentStateParams,
): { queryKey?: readonly unknown[]; queryFn?: QueryFunction<FeatureAgentStateResponse> } {
  const nodeId = remoteSessionNode(sessionId);
  if (nodeId === null) return {};
  return {
    queryKey: ["mesh", nodeId, "agent-state", featureId, params],
    queryFn: ({ signal }) => readOnMachine(nodeId, featureId, params, signal),
  };
}
