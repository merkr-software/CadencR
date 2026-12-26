import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  pluginPageConversations,
  type ForgeConversation,
  type ForgeSubjectKind,
} from "@cadencr/tab-sdk/api";

import { answered, asPageError, type PageError } from "@/lib/errors";
import type { Repository } from "@/lib/repositories";

/** The conversations started from here, by what they are about. */
export interface Conversations {
  of: (kind: ForgeSubjectKind, repository: Repository, number: number) => ForgeConversation[];
  error: PageError | null;
  refresh: () => void;
}

const NONE: ForgeConversation[] = [];
const isBusy = ({ activity }: ForgeConversation): boolean =>
  activity === "working" || activity === "waiting";

const keyOf = (kind: ForgeSubjectKind, repository: string, number: number): string =>
  `${kind} ${repository} ${number}`;

export const conversationsKey = (repository: string): unknown[] => ["conversations", repository];

/** Followed closely while an agent works, and read again on each return to the page. */
export function useConversations(repositories: Repository[]): Conversations {
  const results = useQueries({
    queries: repositories.map(({ url }) => ({
      queryKey: conversationsKey(url),
      queryFn: () => answered(pluginPageConversations({ repository: url })),
      staleTime: 0,
      refetchInterval: ({ state }: { state: { data?: ForgeConversation[] } }) =>
        state.data?.some(isBusy) ? 4_000 : 30_000,
    })),
  });
  const pages = results.map((result) => result.data);
  const bySubject = useMemo(() => {
    const found = new Map<string, ForgeConversation[]>();
    pages.forEach((page, index) => {
      const url = repositories[index]?.url;
      if (!page || !url) return;
      for (const conversation of page) {
        const key = keyOf(conversation.kind, url, conversation.number);
        found.set(key, [...(found.get(key) ?? []), conversation]);
      }
    });
    return found;
    // The answers themselves, not the array made on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositories, ...pages]);
  const failed = results.find((result) => result.error)?.error;
  return {
    of: (kind, repository, number) => bySubject.get(keyOf(kind, repository.url, number)) ?? NONE,
    error: failed ? asPageError(failed) : null,
    refresh: () => results.forEach((result) => void result.refetch()),
  };
}

/** What an agent is doing about it, for a row. The busiest one speaks. */
export function agentLine(conversations: ForgeConversation[]): {
  text: string;
  live: boolean;
} | null {
  const waiting = conversations.find(({ activity }) => activity === "waiting");
  if (waiting) return { text: "Agent needs an answer", live: true };
  const working = conversations.find(({ activity }) => activity === "working");
  if (working)
    return { text: working.purpose === "review" ? "Agent reviewing" : "Agent working", live: true };
  const findings = conversations.reduce((sum, { open_findings }) => sum + open_findings, 0);
  if (findings > 0)
    return {
      text: findings === 1 ? "1 finding to read" : `${findings} findings to read`,
      live: false,
    };
  return null;
}
