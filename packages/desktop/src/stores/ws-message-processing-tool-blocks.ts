import type { AgentBlockData } from "@/types/agent-block";
import { MCP_PREFIX } from "@/lib/mcp-tool-parser";
import { isFileChangeTool, isTaskTodoTool, normalizeToolName } from "@/lib/tool-adapter";
import { isSubagentCarrier } from "@/lib/tool-display-policy";

interface ToolBlockState {
  toolUseIdToBlock: Map<string, AgentBlockData>;
}

export function createToolUseBlock(
  state: ToolBlockState,
  blockId: string,
  contentBlock: Record<string, unknown>,
  parentToolUseId: string | null,
  createdAt: string,
  includeInput: boolean,
  messageDbId?: number,
): AgentBlockData {
  const rawToolName = typeof contentBlock.name === "string" ? contentBlock.name : "unknown";
  const toolName = normalizeToolName(rawToolName);

  const toolUseId = contentBlock.id as string;
  const input = initialToolInput(toolName, contentBlock.input, includeInput);
  const block: AgentBlockData = {
    id: blockId,
    type: "tool_call",
    content: input,
    toolName,
    toolArgs: input,
    toolUseId,
    parentToolUseId,
    createdAt,
    ...(messageDbId !== undefined ? { messageDbId } : {}),
    ...(isSubagentCarrier({ type: "tool_call", toolName }) ? { childBlocks: [] } : {}),
  };
  if (!state.toolUseIdToBlock.has(toolUseId)) {
    state.toolUseIdToBlock.set(toolUseId, block);
  }
  return block;
}

function initialToolInput(toolName: string, input: unknown, includeInput: boolean): string {
  if (includeInput) return JSON.stringify(input ?? {});
  if (!shouldKeepInitialToolInput(toolName) || !isNonEmptyRecord(input)) return "";
  return JSON.stringify(input);
}

const INITIAL_INPUT_TOOLS = new Set([
  "Bash",
  "TodoWrite",
  "Read",
  "LS",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  "Skill",
  "ToolSearch",
]);

function shouldKeepInitialToolInput(toolName: string): boolean {
  return (
    INITIAL_INPUT_TOOLS.has(toolName) ||
    isTaskTodoTool(toolName) ||
    isFileChangeTool(toolName) ||
    toolName.startsWith(MCP_PREFIX)
  );
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.keys(value).length > 0;
}
