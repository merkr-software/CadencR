import type { PluginPull } from "@cadencr/tab-sdk/api";

import { count } from "@/lib/text";
import { ago } from "@/lib/time";

export type Tone = "you" | "bad" | "good" | "busy" | "calm";

export interface PullStatus {
  text: string;
  tone: Tone;
}

export type PullGroup = "waiting" | "yours" | "others";

export const isOpen = (pull: PluginPull): boolean =>
  pull.state === "open" || pull.state === "draft";

/** The user reviewed it, and it changed since. */
export function hasNewCommits(pull: PluginPull): boolean {
  const { review } = pull.viewer;
  return isOpen(pull) && review?.head_sha != null && review.head_sha !== pull.head_sha;
}

/** What the next step is, and whose. */
export function groupOf(pull: PluginPull): PullGroup {
  const { is_author, review_requested, review } = pull.viewer;
  if (is_author) return "yours";
  if (pull.state !== "open") return "others";
  // An approval stands until its author asks again.
  const answered = review && review.state !== "approved" && hasNewCommits(pull);
  return review_requested || answered ? "waiting" : "others";
}

/** Where it stands, in one short sentence written for the reader. */
export function statusOf(pull: PluginPull): PullStatus {
  if (pull.state === "merged") return { text: `Merged ${ago(pull.updated_at)}`, tone: "calm" };
  if (pull.state === "closed") return { text: `Closed ${ago(pull.updated_at)}`, tone: "calm" };
  if (pull.viewer.is_author) return yours(pull);
  if (pull.state === "draft") return { text: "Still a draft", tone: "calm" };
  return theirs(pull);
}

function yours(pull: PluginPull): PullStatus {
  if (pull.conflicts) return { text: "Has conflicts to fix", tone: "bad" };
  if (pull.checks === "failing") return { text: "Checks are failing", tone: "bad" };
  if (pull.decision === "changes_requested") return { text: "Changes were asked for", tone: "you" };
  if (pull.unresolved_threads)
    return { text: `${count(pull.unresolved_threads, "thread")} to resolve`, tone: "you" };
  if (pull.state === "draft") return { text: "Your draft", tone: "calm" };
  if (pull.checks === "running") return { text: "Checks are running", tone: "busy" };
  if (pull.decision === "approved") return { text: "Approved, ready to merge", tone: "good" };
  return pull.reviewers.length > 0
    ? { text: "Waiting for a review", tone: "calm" }
    : { text: "Nobody was asked to review it", tone: "calm" };
}

function theirs(pull: PluginPull): PullStatus {
  const { review, review_requested } = pull.viewer;
  const author = pull.author?.login ?? "The author";
  const changed = hasNewCommits(pull);
  const approved = review?.state === "approved";
  if (changed && (review_requested || !approved))
    return { text: "New commits since your review", tone: "you" };
  if (review_requested) return { text: `${author} asked for your review`, tone: "you" };
  if (approved)
    return changed
      ? { text: "New commits since your approval", tone: "calm" }
      : { text: "You approved it", tone: "good" };
  if (review?.state === "changes_requested")
    return { text: `You asked ${author} for changes`, tone: "calm" };
  if (review) return { text: "You left comments", tone: "calm" };
  if (pull.decision === "approved") return { text: "Approved", tone: "good" };
  if (pull.decision === "changes_requested")
    return { text: "Changes were asked for", tone: "calm" };
  return { text: "Waiting for a review", tone: "calm" };
}

export function grouped<T extends { pull: PluginPull }>(items: T[]): Record<PullGroup, T[]> {
  const groups: Record<PullGroup, T[]> = { waiting: [], yours: [], others: [] };
  for (const item of items) groups[groupOf(item.pull)].push(item);
  return groups;
}

/** Reviewed as far as the user goes: what is left is to merge it. */
export const landable = (pull: PluginPull): boolean =>
  pull.viewer.is_author || (pull.viewer.review?.state === "approved" && !hasNewCommits(pull));
