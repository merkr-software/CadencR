import type { AgentBlockData } from "@/types/agent-block";
import { findMcpResponse } from "@/lib/mcp-result";
import { mcpToolKey, parseMcpTool } from "@/lib/mcp-tool-parser";
import { isSubagentCarrier } from "@/lib/tool-display-policy";
import { isToolArgsObject as isRecord, stringArg } from "@/lib/tool-args";

const SPAWN_SESSION_TOOL = "project_spawn_session";
const SPAWN_SESSION_TOOL_KEY = `cadencr-project:${SPAWN_SESSION_TOOL}`;

/**
 * A `project_spawn_session` call: the agent started another Cadencr
 * conversation. It draws as a sub-agent card that opens that conversation.
 */
export function isSpawnedSessionCarrier(block: Pick<AgentBlockData, "type" | "toolName">): boolean {
  // The suffix check keeps the stream builders' per-block cost to one string
  // compare; only a likely match pays for the MCP identity parse.
  return (
    block.type === "tool_call" &&
    !!block.toolName?.endsWith(SPAWN_SESSION_TOOL) &&
    mcpToolKey(block.toolName) === SPAWN_SESSION_TOOL_KEY
  );
}

/**
 * Any call that launched an agent the transcript shows as its own card: a
 * provider sub-agent or a spawned Cadencr conversation. Such cards never fold
 * into a compact run or a Summary recap.
 */
export function isAgentCardCarrier(
  block: Pick<AgentBlockData, "type" | "toolName" | "subagent">,
): boolean {
  return isSubagentCarrier(block) || isSpawnedSessionCarrier(block);
}

/** What the agent asked for, before the spawned conversation reports its own facts. */
export interface SpawnRequest {
  title: string | null;
  provider: string | null;
  model: string | null;
  thinkingLevel: string | null;
  initialMessage: string | null;
}

export function parseSpawnRequest(toolName: string, toolArgs: string | undefined): SpawnRequest {
  const args = parseMcpTool(toolName, toolArgs)?.arguments ?? {};
  const arg = (key: string): string | null => stringArg(args, key)?.trim() || null;
  return {
    title: arg("title"),
    provider: arg("provider"),
    model: arg("model"),
    thinkingLevel: arg("thinking_level"),
    initialMessage: arg("initial_message"),
  };
}

/** The conversation `project_spawn_session` created, read from its tool result. */
export interface SpawnResult {
  featureId: number;
  sessionId: number | null;
  projectId: number | null;
  projectName: string | null;
  crossProject: boolean;
  /** The conversation exists but its first prompt could not be sent. */
  dispatchError: string | null;
}

/** Reads the spawn response out of a tool result, whatever the provider wrapped it in. */
export function parseSpawnResult(content: string | undefined): SpawnResult | null {
  const response = findMcpResponse(content, (record) => numberValue(record.featureId) != null);
  if (!response) return null;
  const project = isRecord(response.project) ? response.project : undefined;
  return {
    featureId: response.featureId as number,
    sessionId: numberValue(response.sessionId),
    projectId: numberValue(project?.id),
    projectName: typeof project?.name === "string" ? project.name : null,
    crossProject: response.crossProject === true,
    dispatchError: typeof response.dispatchError === "string" ? response.dispatchError : null,
  };
}

/** A conversation `project_spawn_session` started on another machine of the mesh. */
export interface RemoteSpawnResult {
  nodeId: string;
  machineName: string;
  /**
   * The session's cross-machine id: its follow is keyed by it. Null when this
   * machine does not know it (a child spawned on the machine it is shown from).
   */
  sessionUuid: string | null;
  /** This conversation follows it (its gates or its end come back here). */
  followed: boolean;
  /** Opens it on that machine; absent from a machine that predates it. */
  conversationUuid: string | null;
  dispatchError: string | null;
}

export function parseRemoteSpawnResult(content: string | undefined): RemoteSpawnResult | null {
  const response = findMcpResponse(
    content,
    (record) => typeof record.node_id === "string" && typeof record.session_uuid === "string",
  );
  if (!response) return null;
  const text = (key: string): string | null =>
    typeof response[key] === "string" ? (response[key] as string) : null;
  return {
    nodeId: response.node_id as string,
    machineName: text("machine_name") ?? (response.node_id as string),
    sessionUuid: response.session_uuid as string,
    followed: response.followed === true,
    conversationUuid: text("conversation_uuid"),
    dispatchError: text("dispatchError"),
  };
}
function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
