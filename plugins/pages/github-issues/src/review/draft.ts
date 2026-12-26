import type {
  PluginLineComment,
  PluginPullFile,
  PluginReviewEvent,
  PluginReviewSubmission,
} from "@cadencr/tab-sdk/api";
import { numberOn, textAt, type DiffHunk, type DiffSide } from "@cadencr/tab-kit/diff";

import { hunksOf } from "@/diff/hunks";

/** Lines of one side of a file, by their numbers and by what they say. */
export type Lines = {
  side: DiffSide;
  line: number;
  startLine: number | null;
  /** `null` when that is not known: they cannot be found again. */
  text: string | null;
};

/** A comment written on lines and not sent yet. */
export type DraftComment = Lines & {
  id: string;
  path: string;
  body: string;
  /** The commit its line numbers count on. */
  headSha: string;
  /** Those lines are not in the diff on screen: it is sent with the review's own text. */
  lost: boolean;
};

/** What the user is about to send. Kept on this computer until then. */
export type DraftReview = {
  /** The commit that was on screen when it was last written; empty with it. */
  headSha: string;
  body: string;
  comments: DraftComment[];
};

export const EMPTY_DRAFT: DraftReview = { headSha: "", body: "", comments: [] };

export const isEmpty = (draft: DraftReview): boolean =>
  draft.comments.length === 0 && draft.body.trim() === "";

/** `lines 3 to 5`, or `line 5`. */
export const linesOf = ({ startLine, line }: Pick<Lines, "startLine" | "line">): string =>
  startLine !== null && startLine !== line ? `lines ${startLine} to ${line}` : `line ${line}`;

/** Some comments still count their lines on another commit than `headSha`. */
export const isBehind = (draft: DraftReview, headSha: string): boolean =>
  draft.comments.some((comment) => !comment.lost && comment.headSha !== headSha);

/**
 * The same comments on another commit: each follows its lines when they are
 * still in the diff, once and unchanged.
 */
export function moved(draft: DraftReview, headSha: string, files: PluginPullFile[]): DraftReview {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const comments = draft.comments.map((comment) => {
    if (comment.headSha === headSha) return comment;
    const file = byPath.get(comment.path);
    const now = file ? found(comment, hunksOf(file)) : null;
    return now ? { ...comment, ...now, headSha, lost: false } : { ...comment, lost: true };
  });
  return { ...draft, headSha, comments };
}

/** Where the same lines are now, `null` when that is not sure. */
export function found(
  { side, line, startLine, text }: Lines,
  hunks: DiffHunk[],
): Pick<Lines, "line" | "startLine"> | null {
  if (text === null) return null;
  const height = line - (startLine ?? line);
  const isHere = (end: number): boolean => textAt(hunks, side, end - height, end) === text;
  const at = (end: number): Pick<Lines, "line" | "startLine"> => ({
    line: end,
    startLine: startLine === null ? null : end - height,
  });
  const last = text.slice(text.lastIndexOf("\n") + 1);
  const places = hunks
    .flatMap((hunk) => hunk.lines)
    .filter((candidate) => candidate.text === last)
    .flatMap((candidate) => numberOn(candidate, side) ?? [])
    .filter(isHere);
  // Twice in the diff, it could be about either: only the same place tells.
  const end = places.length === 1 ? places[0] : places.find((place) => place === line);
  return end === undefined ? null : at(end);
}

/** What GitHub is sent about commit `headSha`. A comment without its lines keeps its words. */
export function submissionOf(
  draft: DraftReview,
  event: PluginReviewEvent,
  headSha: string,
): PluginReviewSubmission {
  const comments: PluginLineComment[] = [];
  const parts = [draft.body.trim()];
  for (const comment of draft.comments) {
    const { path, side, line, startLine } = comment;
    const body = comment.body.trim();
    if (comment.lost)
      parts.push(`\`${path}\`, ${linesOf(comment)} at ${comment.headSha}:\n\n${body}`);
    else comments.push({ path, side, line, body, ...(startLine ? { start_line: startLine } : {}) });
  }
  return { event, head_sha: headSha, body: parts.filter(Boolean).join("\n\n"), comments };
}

/** What is left once `sent` was: what was written while it was on its way. */
export function without(draft: DraftReview, sent: DraftReview): DraftReview {
  const gone = new Map(sent.comments.map(({ id, body }) => [id, body]));
  const comments = draft.comments.filter(({ id, body }) => gone.get(id) !== body);
  const body = draft.body === sent.body ? "" : draft.body;
  const left = { ...draft, body, comments };
  return isEmpty(left) ? EMPTY_DRAFT : left;
}

/** Why it cannot be sent as `event`, in words; `null` when it can. */
export function cannotSend(
  draft: DraftReview,
  event: PluginReviewEvent,
  { isAuthor, headSha }: { isAuthor: boolean; headSha: string },
): string | null {
  if (isAuthor && event !== "comment")
    return "GitHub lets you only comment on your own pull request.";
  if (event !== "approve" && isEmpty(draft)) return "Write a comment first, on a line or here.";
  if (isBehind(draft, headSha))
    return "Your comments are not on the latest lines yet: they get there in Files changed.";
  return null;
}
