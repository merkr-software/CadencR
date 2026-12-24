import type { FeatureResources, ProcessResources } from "@/api/generated";
import { formatBytes } from "@/lib/diff-thresholds";
import type { UiTranslator } from "@/lib/i18n/ui";

export interface Usage {
  cpu_percent: number;
  memory_bytes: number;
}

/** Processes of one conversation that share a name, added up. */
export interface ProcessGroup extends Usage, Pick<ProcessResources, "name" | "source"> {
  count: number;
}

export interface ProcessEntry {
  process: ProcessResources;
  conversation: FeatureResources;
}

/** One conversation with its total; its processes are sorted like the conversations. */
export interface ConversationUsage {
  conversation: FeatureResources;
  usage: Usage;
  processes: ProcessResources[];
}

export type ProcessSort = "cpu" | "memory";

const MEGABYTE = 1024 ** 2;
const GIGABYTE = 1024 ** 3;

export function sumUsage(entries: readonly Usage[]): Usage {
  return entries.reduce<Usage>(
    (sum, entry) => ({
      cpu_percent: sum.cpu_percent + entry.cpu_percent,
      memory_bytes: sum.memory_bytes + entry.memory_bytes,
    }),
    { cpu_percent: 0, memory_bytes: 0 },
  );
}

/**
 * Heaviest first. One busy core weighs as much as a gigabyte, so either one
 * brings a group to the top; the name settles ties.
 */
export function groupProcesses(processes: readonly ProcessResources[]): ProcessGroup[] {
  const groups = new Map<string, ProcessGroup>();
  for (const process of processes) {
    const { name, source } = process;
    const key = `${source}:${name}`;
    const group = groups.get(key);
    groups.set(key, {
      name,
      source,
      count: (group?.count ?? 0) + 1,
      ...sumUsage(group ? [group, process] : [process]),
    });
  }
  const weight = (group: Usage): number => group.cpu_percent / 100 + group.memory_bytes / GIGABYTE;
  return [...groups.values()].sort(
    (a, b) =>
      weight(b) - weight(a) || a.name.localeCompare(b.name) || (a.source < b.source ? -1 : 1),
  );
}

/**
 * The largest figure first. Compared as shown (whole percents and megabytes),
 * then by the other figure: the noise of idle processes would otherwise
 * reshuffle them at every measure. Callers settle what is still a tie.
 */
function compareUsage(sort: ProcessSort): (a: Usage, b: Usage) => number {
  const cpu = (usage: Usage): number => Math.round(usage.cpu_percent);
  const memory = (usage: Usage): number => Math.round(usage.memory_bytes / MEGABYTE);
  const [first, second] = sort === "cpu" ? [cpu, memory] : [memory, cpu];
  return (a, b) => first(b) - first(a) || second(b) - second(a);
}

/** Every process of every conversation, ranked together. */
export function sortedProcesses(
  conversations: readonly FeatureResources[],
  sort: ProcessSort,
): ProcessEntry[] {
  const compare = compareUsage(sort);
  return conversations
    .flatMap((conversation) => conversation.processes.map((process) => ({ process, conversation })))
    .sort((a, b) => compare(a.process, b.process) || a.process.pid - b.process.pid);
}

/** Conversations ranked by their total, each with its own processes ranked. */
export function sortedConversations(
  conversations: readonly FeatureResources[],
  sort: ProcessSort,
): ConversationUsage[] {
  const compare = compareUsage(sort);
  return conversations
    .map((conversation) => ({
      conversation,
      usage: sumUsage(conversation.processes),
      processes: [...conversation.processes].sort((a, b) => compare(a, b) || a.pid - b.pid),
    }))
    .sort(
      (a, b) => compare(a.usage, b.usage) || a.conversation.feature_id - b.conversation.feature_id,
    );
}

/**
 * What fills a usage bar: the largest of the figures shown together, but no less
 * than one core and half a gigabyte, so that an idle machine does not look busy.
 */
export function usageScale(usages: readonly Usage[]): Usage {
  return usages.reduce<Usage>(
    (scale, usage) => ({
      cpu_percent: Math.max(scale.cpu_percent, usage.cpu_percent),
      memory_bytes: Math.max(scale.memory_bytes, usage.memory_bytes),
    }),
    { cpu_percent: 100, memory_bytes: GIGABYTE / 2 },
  );
}

/** Whole megabytes, then gigabytes with one decimal: finer digits only flicker. */
export function formatMemory(bytes: number, t: UiTranslator): string {
  if (bytes >= GIGABYTE) return formatBytes(bytes, t, "GB");
  return t("format.megabytes", "{{size, number}} MB", {
    size: bytes / MEGABYTE,
    // Also what lets i18next keep one formatter, instead of one per value.
    formatParams: { size: { maximumFractionDigits: 0 } },
  });
}
