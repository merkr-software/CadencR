import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  pluginPagePullCancelMerge,
  pluginPagePullComment,
  pluginPagePullFinding,
  pluginPagePullMerge,
  pluginPagePullReply,
  pluginPagePullResolved,
  pluginPagePullReview,
  pluginPagePullState,
  type MergeChoice,
  type MergeOutcome,
  type PluginPullChangeKind,
  type PluginReviewEvent,
} from "@cadencr/tab-sdk/api";
import { useCadencr } from "@cadencr/tab-sdk/react";

import { conversationsKey } from "@/agents/conversations";
import { placeOf } from "@/lib/repositories";
import type { Act } from "@/lib/useAct";
import type { ReviewTools } from "@/review/context";
import { submissionOf } from "@/review/draft";
import type { DraftReviewStore } from "@/review/useDraftReview";
import { pullKey, readAgain, type PullRef } from "./queries";

const OUTCOMES: Record<MergeOutcome, string> = {
  merged: "Merged",
  merging: "GitHub is merging it",
  auto_merge_enabled: "It will merge once it is ready",
  queued: "Added to the merge queue",
};
const SENT: Record<PluginReviewEvent, string> = {
  approve: "Approved",
  request_changes: "Your review asks for changes",
  comment: "Your review was sent",
};

export interface PullActions extends Pick<ReviewTools, "reply" | "resolve" | "decide"> {
  sendReview: (event: PluginReviewEvent) => Promise<boolean>;
  comment: (body: string) => Promise<boolean>;
  change: (change: PluginPullChangeKind) => Promise<boolean>;
  merge: (choice: MergeChoice) => Promise<boolean>;
  cancelMerge: () => Promise<boolean>;
}

/**
 * Everything the user can write. Each waits for GitHub, then reads the pull
 * request again: the page never shows what was not accepted.
 */
export function usePullActions(
  pull: PullRef,
  headSha: string,
  store: DraftReviewStore,
  { run }: Act,
): PullActions {
  const client = useCadencr();
  const queries = useQueryClient();
  return useMemo(() => {
    const { number, repository } = pull;
    const place = placeOf(repository);
    const say = (title: string, description?: string | null): void => {
      void client.ui.toast({
        title,
        variant: "success",
        ...(description ? { description } : {}),
      });
    };
    const write = (name: string, failure: string, work: () => Promise<unknown>): Promise<boolean> =>
      run(name, failure, async () => {
        await work();
        await readAgain(queries, pull);
      });
    return {
      sendReview: (event) =>
        write("review", "Your review could not be sent", async () => {
          const { draft } = store;
          await pluginPagePullReview(number, submissionOf(draft, event, headSha), place);
          store.settle(draft);
          say(SENT[event]);
        }),
      comment: (body) =>
        write("comment", "Your comment could not be sent", () =>
          pluginPagePullComment(number, { body }, place),
        ),
      reply: (thread, body) =>
        write(`reply ${thread.id}`, "Your reply could not be sent", () =>
          pluginPagePullReply(number, { thread: thread.id, body }, place),
        ),
      resolve: (thread, resolved) =>
        write(`resolve ${thread.id}`, "The thread could not be changed", () =>
          pluginPagePullResolved(number, { thread: thread.id, resolved }, place),
        ),
      change: (change) =>
        write(change, "GitHub did not change its state", () =>
          pluginPagePullState(number, { change }, place),
        ),
      merge: (choice) =>
        write("merge", "It could not be merged", async () => {
          const { outcome, warning } = await pluginPagePullMerge(number, choice, place);
          say(OUTCOMES[outcome], warning);
        }),
      cancelMerge: () =>
        write("cancel-merge", "The merge could not be cancelled", () =>
          pluginPagePullCancelMerge(number, place),
        ),
      decide: (finding, status) =>
        run(`${status} ${finding.id}`, "The finding could not be changed", async () => {
          await pluginPagePullFinding(number, finding.id, { status });
          await queries.invalidateQueries({ queryKey: pullKey(pull, "findings") });
          void queries.invalidateQueries({ queryKey: conversationsKey(repository.url) });
        }),
    };
  }, [client, headSha, pull, queries, run, store]);
}
