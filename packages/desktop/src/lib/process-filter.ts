import type { FeatureResources } from "@/api/generated";
import { foldText, queryTokens } from "@/lib/command-palette/palette-score";

export function isFiltering(query: string): boolean {
  return queryTokens(query).length > 0;
}

/**
 * What matches every word of `query`, case- and accent-blind. A conversation
 * whose own title and project match keeps all its processes; otherwise it keeps
 * those whose name or pid completes the match ("web rustc"), or goes away.
 */
export function filterConversations(
  conversations: readonly FeatureResources[],
  query: string,
): readonly FeatureResources[] {
  const words = queryTokens(query);
  if (words.length === 0) return conversations;
  return conversations.flatMap((conversation) => {
    const names = foldText(`${conversation.project_name}\n${conversation.title}`);
    const missing = words.filter((word) => !names.includes(word));
    if (missing.length === 0) return [conversation];
    const processes = conversation.processes.filter((process) => {
      const name = foldText(process.name);
      const pid = String(process.pid);
      return missing.every((word) => name.includes(word) || pid.startsWith(word));
    });
    return processes.length > 0 ? [{ ...conversation, processes }] : [];
  });
}
