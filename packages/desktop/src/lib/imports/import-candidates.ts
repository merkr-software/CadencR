import type { ImportConversationSummary, ImportLocation } from "@/api/generated";

/** One conversation an agent kept on this machine, with the agent it came from. */
export interface ImportCandidate {
  /** Unique across providers: two agents may use the same session id. */
  key: string;
  provider: string;
  conversation: ImportConversationSummary;
}

/** The conversations of one place: the project's folder, or one of its worktrees. */
export interface ImportGroup {
  location: ImportLocation;
  candidates: ImportCandidate[];
}

export interface ImportFilter {
  /** `null` for every agent. */
  provider: string | null;
  query: string;
  showImported: boolean;
}

export function importKey(provider: string, sessionId: string): string {
  return `${provider}:${sessionId}`;
}

export function isImportable({ conversation }: ImportCandidate): boolean {
  return !conversation.already_imported;
}

function matchesQuery({ conversation }: ImportCandidate, words: readonly string[]): boolean {
  const text = `${conversation.title} ${conversation.location.branch ?? ""}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

export function filterCandidates(
  candidates: readonly ImportCandidate[],
  { provider, query, showImported }: ImportFilter,
): ImportCandidate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return candidates.filter(
    (candidate) =>
      (provider === null || candidate.provider === provider) &&
      (showImported || isImportable(candidate)) &&
      matchesQuery(candidate, words),
  );
}

/** Milliseconds, the oldest possible for a missing or unreadable date. */
function modifiedAt({ conversation }: ImportCandidate): number {
  const time = Date.parse(conversation.modified_at ?? "");
  return Number.isNaN(time) ? 0 : time;
}

export function latestFirst(candidates: readonly ImportCandidate[]): ImportCandidate[] {
  return [...candidates].sort((a, b) => modifiedAt(b) - modifiedAt(a));
}

/** The project's folder first, then its worktrees; the latest conversation leads everywhere. */
export function groupByPlace(candidates: readonly ImportCandidate[]): ImportGroup[] {
  const groups = new Map<string, ImportGroup>();
  // Sorted first, so the groups come out in the order of their latest conversation.
  for (const candidate of latestFirst(candidates)) {
    const { location } = candidate.conversation;
    const group = groups.get(location.path);
    if (group) group.candidates.push(candidate);
    else groups.set(location.path, { location, candidates: [candidate] });
  }
  const isWorktree = (group: ImportGroup): number => (group.location.kind === "worktree" ? 1 : 0);
  return [...groups.values()].sort((a, b) => isWorktree(a) - isWorktree(b));
}

/** A checkbox over several conversations: all, some or none of them selected. */
export function selectionState(
  candidates: readonly ImportCandidate[],
  selected: ReadonlySet<string>,
): boolean | "indeterminate" {
  const count = candidates.filter(({ key }) => selected.has(key)).length;
  if (count === 0) return false;
  return count === candidates.length ? true : "indeterminate";
}

/** Takes them all out when all are in, otherwise adds the missing ones. */
export function toggleCandidates(
  selected: ReadonlySet<string>,
  candidates: readonly ImportCandidate[],
): ReadonlySet<string> {
  const next = new Set(selected);
  const remove = selectionState(candidates, selected) === true;
  for (const { key } of candidates) {
    if (remove) next.delete(key);
    else next.add(key);
  }
  return next;
}
