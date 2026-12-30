import { z } from "zod";
import type { AgentBlockData } from "@/types/agent-block";
import { findMcpResponse } from "@/lib/mcp-result";
import { mcpToolKey } from "@/lib/mcp-tool-parser";
import { isAgentCardCarrier } from "@/lib/spawned-session";
import type { ToolResults } from "@/lib/tool-results";

const CREATE_TOOL = "project_visual_create";
const EDIT_TOOL = "project_visual_edit";
const CARRIER_KEYS: ReadonlySet<string> = new Set([
  `cadencr-project:${CREATE_TOOL}`,
  `cadencr-project:${EDIT_TOOL}`,
]);

/**
 * A `project_visual_create` / `project_visual_edit` call: the agent made a
 * version of a visual artifact. It draws as the visual itself, read from its
 * result and the service, never from its (possibly truncated) arguments.
 */
export function isVisualArtifactCarrier(block: Pick<AgentBlockData, "type" | "toolName">): boolean {
  // The suffix checks keep the stream builders' per-block cost to two string
  // compares; only a likely match pays for the MCP identity parse.
  const name = block.toolName;
  if (block.type !== "tool_call" || !name) return false;
  if (!name.endsWith(CREATE_TOOL) && !name.endsWith(EDIT_TOOL)) return false;
  const key = mcpToolKey(name);
  return key !== undefined && CARRIER_KEYS.has(key);
}

/** The version a successful create or edit made. */
export interface VisualArtifactRef {
  visualId: number;
  version: number;
  title: string;
}

const VisualArtifactResponse = z.object({
  visual_id: z.number().int(),
  version: z.number().int(),
  title: z.string(),
});

/**
 * Reads the version a create or edit made out of its tool result, whatever the
 * provider wrapped it in. Null for an error message or any other shape.
 */
export function parseVisualArtifactResult(content: string | undefined): VisualArtifactRef | null {
  const response = findMcpResponse(content, (record) => "visual_id" in record);
  const parsed = VisualArtifactResponse.safeParse(response);
  if (!parsed.success) return null;
  return {
    visualId: parsed.data.visual_id,
    version: parsed.data.version,
    title: parsed.data.title,
  };
}

/** Results are immutable blocks: each is parsed once, however often the stream rebuilds. */
const parsedResults = new WeakMap<AgentBlockData, VisualArtifactRef | null>();

/** The version a carrier's result reports, or null when the call failed or made none. */
export function visualArtifactOf(result: AgentBlockData): VisualArtifactRef | null {
  if (result.isError) return null;
  const cached = parsedResults.get(result);
  if (cached !== undefined) return cached;
  const parsed = parseVisualArtifactResult(result.content);
  parsedResults.set(result, parsed);
  return parsed;
}

/**
 * How a carrier that does not draw its visual in full draws instead, by tool
 * use id: `superseded` — a later carrier in the stream made a newer version of
 * the same visual, so this one folds to a line; `no-visual` — the call failed
 * or its result names no version, so it is an ordinary tool line. A carrier
 * absent from the index draws its visual (or its loader while it runs).
 */
export type VisualCarrierIndex = ReadonlyMap<string, "superseded" | "no-visual">;

export const EMPTY_VISUAL_CARRIER_INDEX: VisualCarrierIndex = new Map();

/**
 * Walks the stream once, in order: only carriers with a result pay any work,
 * and only a pending or failed later call leaves an earlier version standing.
 */
export function indexVisualCarriers(
  blocks: readonly AgentBlockData[],
  results: ToolResults,
): VisualCarrierIndex {
  const index = new Map<string, "superseded" | "no-visual">();
  indexInto(blocks, results, index, new Map());
  return index.size === 0 ? EMPTY_VISUAL_CARRIER_INDEX : index;
}

/**
 * Index `blocks` in transcript order, a sub-agent's own blocks where its call
 * sits: the live stream nests them in that call's `childBlocks`.
 */
function indexInto(
  blocks: readonly AgentBlockData[],
  results: ToolResults,
  index: Map<string, "superseded" | "no-visual">,
  latest: Map<number, string>,
): void {
  for (const block of blocks) {
    if (block.childBlocks) indexInto(block.childBlocks, results, index, latest);
    if (!block.toolUseId || !isVisualArtifactCarrier(block)) continue;
    const result = results.get(block.toolUseId);
    if (!result) continue;
    const artifact = visualArtifactOf(result);
    if (!artifact) {
      index.set(block.toolUseId, "no-visual");
      continue;
    }
    const previous = latest.get(artifact.visualId);
    if (previous !== undefined && previous !== block.toolUseId) index.set(previous, "superseded");
    // A block listed twice (a re-sent history page) is the latest at its last place.
    index.delete(block.toolUseId);
    latest.set(artifact.visualId, block.toolUseId);
  }
}

/**
 * The index of a session's blocks, which hold their own tool results: what the
 * history pager counts rows with, so it groups them as the stream does. A
 * session with no visual call pays one scan.
 */
export function indexVisualCarriersIn(blocks: readonly AgentBlockData[]): VisualCarrierIndex {
  if (!hasVisualCarrier(blocks)) return EMPTY_VISUAL_CARRIER_INDEX;
  const results = new Map<string, AgentBlockData>();
  collectResults(blocks, results);
  return indexVisualCarriers(blocks, results);
}

function hasVisualCarrier(blocks: readonly AgentBlockData[]): boolean {
  return blocks.some(
    (block) =>
      isVisualArtifactCarrier(block) ||
      (block.childBlocks !== undefined && hasVisualCarrier(block.childBlocks)),
  );
}

/** The results among `blocks`, sub-agents' nested ones included. */
function collectResults(
  blocks: readonly AgentBlockData[],
  results: Map<string, AgentBlockData>,
): void {
  for (const block of blocks) {
    if (block.type === "tool_result" && block.toolUseId) results.set(block.toolUseId, block);
    if (block.childBlocks) collectResults(block.childBlocks, results);
  }
}

/** A key that changes only when the index's entries do, to keep its identity across rebuilds. */
export function visualCarrierIndexKey(index: VisualCarrierIndex): string {
  let key = "";
  for (const [toolUseId, state] of index) key += `${toolUseId}\u0000${state}\u0001`;
  return key;
}

/** Whether `block` draws a visual in full: a carrier still running, or the latest version. */
export function drawsVisualInFull(block: AgentBlockData, index: VisualCarrierIndex): boolean {
  if (!isVisualArtifactCarrier(block)) return false;
  return !block.toolUseId || !index.has(block.toolUseId);
}

/**
 * A tool call the transcript draws as its own card in every verbosity mode,
 * never folded into a compact run or counted in a Summary recap: an agent it
 * launched (a sub-agent, a spawned conversation) or a visual it made — still
 * being written, the latest version or a superseded one. A visual call that
 * made no version (`visuals` says which) is an ordinary tool call.
 */
export function isOwnCardCarrier(
  block: Pick<AgentBlockData, "type" | "toolName" | "toolUseId" | "subagent">,
  visuals: VisualCarrierIndex,
): boolean {
  if (isAgentCardCarrier(block)) return true;
  if (!isVisualArtifactCarrier(block)) return false;
  return block.toolUseId === undefined || visuals.get(block.toolUseId) !== "no-visual";
}
