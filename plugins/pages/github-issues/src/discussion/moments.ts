import type {
  PluginComment,
  PluginPullDiscussion,
  PluginPullReview,
  PluginPullThread,
} from "@cadencr/tab-sdk/api";

/** What people said, one after the other. */
export type Moment = { id: string; at: string } & (
  | { kind: "comment"; comment: PluginComment }
  | { kind: "review"; review: PluginPullReview }
  | { kind: "thread"; thread: PluginPullThread }
);

export function timelineOf({ comments, reviews, threads }: PluginPullDiscussion): Moment[] {
  const said: Moment[] = [
    ...comments.map((comment) => ({
      kind: "comment" as const,
      id: comment.id,
      at: comment.created_at,
      comment,
    })),
    // A review with neither a decision nor words only carried the threads below.
    ...reviews
      .filter((review) => review.state !== "commented" || review.body_markdown.trim() !== "")
      .map((review) => ({
        kind: "review" as const,
        id: review.id,
        at: review.submitted_at,
        review,
      })),
    ...threads.map((thread) => ({
      kind: "thread" as const,
      id: thread.id,
      at: thread.comments[0]?.created_at ?? "",
      thread,
    })),
  ];
  return said.sort((a, b) => a.at.localeCompare(b.at));
}
