import { useMemo } from "react";
import type { ForgeConversation, PluginPullDetail } from "@cadencr/tab-sdk/api";

import { useStart, type Start } from "@/agents/useStart";
import { asPageError, type PageError } from "@/lib/errors";
import { useAct } from "@/lib/useAct";
import type { ReviewTools } from "@/review/context";
import { useDraftReview, type DraftReviewStore } from "@/review/useDraftReview";
import { useDiscussion, useFindings, type PullRef } from "./queries";
import { usePullActions, type PullActions } from "./usePullActions";

export interface PullTools {
  tools: ReviewTools;
  /** The commit the user reads, or last read: what a review is about. */
  headSha: string;
  store: DraftReviewStore;
  start: Start;
  actions: PullActions;
  busy: string | null;
  discussion: ReturnType<typeof useDiscussion>;
  findings: ReturnType<typeof useFindings>;
  /** What could not be read of what was written about it. */
  problems: { error: PageError; retry: () => void }[];
}

/** Everything an opened pull request reads and may do. */
export function usePullTools(
  pull: PullRef,
  detail: PluginPullDetail,
  /** The commit whose changes were last shown. */
  held: string | null,
  conversations: ForgeConversation[],
): PullTools {
  const act = useAct(`pull ${pull.repository.url} ${pull.number}`);
  const { busy } = act;
  const store = useDraftReview(pull);
  const headSha = held ?? (store.draft.headSha || detail.head_sha);
  const start = useStart(pull.repository, act);
  const working = conversations.some(({ activity }) => activity === "working");
  const discussion = useDiscussion(pull);
  const findings = useFindings(pull, working);
  const actions = usePullActions(pull, headSha, store, act);
  const tools = useMemo<ReviewTools>(
    () => ({ pull, headSha, store, busy, ...actions }),
    [actions, busy, headSha, pull, store],
  );
  const problems = [discussion, findings].flatMap(({ error, refetch }) =>
    error ? [{ error: asPageError(error), retry: () => void refetch() }] : [],
  );
  return { tools, headSha, store, start, actions, busy, discussion, findings, problems };
}
