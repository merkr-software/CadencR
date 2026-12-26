import { useMemo } from "react";
import type { PluginPullFile } from "@cadencr/tab-sdk/api";

import type { PageError } from "@/lib/errors";
import { savedByKey } from "@/lib/saved";
import type { PullRef } from "@/pulls/queries";
import { EMPTY_DRAFT, isEmpty, moved, without, type DraftComment, type DraftReview } from "./draft";

/** Storage keys take no `/`. */
const storageKey = (kind: string, { repository, number }: PullRef): string =>
  `${kind}:${repository.url.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9_.-]/g, ":")}:${number}`.slice(
    -128,
  );

export interface DraftReviewStore {
  draft: DraftReview;
  loading: boolean;
  /** The stored one could not be read: it is not written over. */
  error: PageError | null;
  retry: () => void;
  /** Adds one, or replaces the one with its id. `headSha`: the commit on screen. */
  put: (comment: DraftComment, headSha: string) => void;
  remove: (id: string) => void;
  setBody: (body: string, headSha: string) => void;
  /** Puts every comment on the lines of another commit. */
  move: (headSha: string, files: PluginPullFile[]) => void;
  /** `sent` is on GitHub. What was written meanwhile stays. */
  settle: (sent: DraftReview) => void;
  clear: () => void;
}

const useSavedReview = savedByKey<DraftReview>(EMPTY_DRAFT);
const orEmpty = (draft: DraftReview): DraftReview => (isEmpty(draft) ? EMPTY_DRAFT : draft);

export function useDraftReview(ref: PullRef): DraftReviewStore {
  const { value: draft, loading, error, change, retry } = useSavedReview(storageKey("review", ref));
  return useMemo(
    () => ({
      draft,
      loading,
      error,
      retry,
      put: (comment, headSha) =>
        change((now) => {
          const known = now.comments.some(({ id }) => id === comment.id);
          return {
            ...now,
            headSha,
            comments: known
              ? now.comments.map((one) => (one.id === comment.id ? comment : one))
              : [...now.comments, comment],
          };
        }),
      remove: (id) =>
        change((now) =>
          orEmpty({ ...now, comments: now.comments.filter((comment) => comment.id !== id) }),
        ),
      setBody: (body, headSha) => change((now) => orEmpty({ ...now, headSha, body })),
      move: (headSha, files) => change((now) => moved(now, headSha, files)),
      settle: (sent) => change((now) => without(now, sent)),
      clear: () => change(() => EMPTY_DRAFT),
    }),
    [change, draft, error, loading, retry],
  );
}

/** Files read, by path, with what they contained: a file that changes is to read again. */
type Viewed = Record<string, string>;
const useSavedViewed = savedByKey<Viewed>({});

export interface ViewedStore {
  viewed: Viewed;
  error: PageError | null;
  retry: () => void;
  mark: (path: string, print: string | null) => void;
}

export function useViewed(ref: PullRef): ViewedStore {
  const { value: viewed, error, retry, change } = useSavedViewed(storageKey("viewed", ref));
  return useMemo(
    () => ({
      viewed,
      error,
      retry,
      mark: (path, print) =>
        change((files) => {
          const others = Object.entries(files).filter(([known]) => known !== path);
          return Object.fromEntries(print === null ? others : [...others, [path, print]]);
        }),
    }),
    [change, error, retry, viewed],
  );
}

/** A short print of a patch: enough to tell that it changed. */
export function printOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1)
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${text.length.toString(36)}.${(hash >>> 0).toString(36)}`;
}
