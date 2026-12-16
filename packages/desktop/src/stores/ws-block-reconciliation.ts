import type { AgentBlockData } from "@/types/agent-block";
import { isCanonicalMcpToolName, isMcpPlaceholderToolName } from "@/lib/mcp-tool-parser";
import { blockMessageDbId } from "./ws-message-identity";

/** null marks an already-ambiguous row identity. */
export type DatabaseIdentityOwners = Map<number, string | null>;

export function buildDatabaseIdentityOwners(
  blocks: AgentBlockData[],
  queued: Array<{ action: string; block: AgentBlockData }>,
): DatabaseIdentityOwners {
  const owners: DatabaseIdentityOwners = new Map();
  const visited = new Set<AgentBlockData>();
  const record = (block: AgentBlockData): void => {
    if (visited.has(block)) return;
    visited.add(block);
    const id = blockMessageDbId(block);
    if (id !== null) {
      owners.set(id, !owners.has(id) || owners.get(id) === block.id ? block.id : null);
    }
    block.childBlocks?.forEach(record);
  };
  blocks.forEach(record);
  // Reserve identities already carried by queued replacements, including one
  // that follows the first identify mutation in this batch.
  for (const mutation of queued) {
    if (mutation.action === "replace_parent" || mutation.action === "replace_block")
      record(mutation.block);
  }
  return owners;
}

function isEmptyToolContent(content: string | undefined): boolean {
  const trimmed = content?.trim() ?? "";
  return trimmed.length === 0 || trimmed === "{}";
}

function isUpgradedMcpPlaceholder(existing: AgentBlockData, incoming: AgentBlockData): boolean {
  return (
    existing.type === "tool_call" &&
    incoming.type === "tool_call" &&
    isMcpPlaceholderToolName(existing.toolName) &&
    isCanonicalMcpToolName(incoming.toolName)
  );
}

function mergeUpgradedMcpPlaceholder(
  existing: AgentBlockData,
  incoming: AgentBlockData,
  childBlocks: AgentBlockData[] | undefined,
): AgentBlockData {
  const keepExistingContent =
    isEmptyToolContent(incoming.content) && !isEmptyToolContent(existing.content);
  return {
    ...existing,
    ...incoming,
    content: keepExistingContent ? existing.content : incoming.content,
    toolArgs: keepExistingContent
      ? (existing.toolArgs ?? existing.content)
      : (incoming.toolArgs ?? incoming.content),
    createdAt: existing.createdAt,
    messageDbId: existing.messageDbId ?? incoming.messageDbId,
    childBlocks,
  };
}

export function mergeDuplicateAppend(
  existing: AgentBlockData,
  incoming: AgentBlockData,
): AgentBlockData {
  const incomingHasChildren = (incoming.childBlocks?.length ?? 0) > 0;
  const childBlocks = incomingHasChildren
    ? incoming.childBlocks
    : (existing.childBlocks ?? incoming.childBlocks);
  if (isUpgradedMcpPlaceholder(existing, incoming)) {
    return mergeUpgradedMcpPlaceholder(existing, incoming, childBlocks);
  }
  const preferExistingContent = existing.content.length >= incoming.content.length;
  if (preferExistingContent && !incomingHasChildren && !incoming.toolArgs) return existing;
  return {
    ...(preferExistingContent ? { ...incoming, ...existing } : { ...existing, ...incoming }),
    content: preferExistingContent ? existing.content : incoming.content,
    childBlocks,
    toolArgs: preferExistingContent
      ? (existing.toolArgs ?? incoming.toolArgs)
      : (incoming.toolArgs ?? existing.toolArgs),
  };
}
