import { useEffect, useMemo } from "react";
import type { PluginPullFile, PluginPullThread, PullFinding } from "@cadencr/tab-sdk/api";

import type { PageError } from "@/lib/errors";
import { useFiles, type PullFilesRead } from "@/pulls/queries";
import { notesByFile, type FileNotes } from "./anchors";
import { useReviewTools } from "./context";
import { isBehind } from "./draft";
import { byFolder } from "./stops";
import { usePlacedFindings } from "./usePlacedFindings";

/** Read without being asked for: more files than this are a list to page through. */
const FILES_AT_ONCE = 300;

export interface Problem {
  error: PageError;
  retry: () => void;
}

export interface Changes {
  /** What is on screen: everything, or what came after `since`. */
  shown: PullFilesRead;
  files: PluginPullFile[];
  /** Everything the pull request changes, by path, as far as it was read. */
  whole: Map<string, PluginPullFile>;
  notes: Map<string, FileNotes>;
  /** Written about, and not among what the pull request changes. */
  strays: string[];
  problems: Problem[];
}

/** The changed files, and everything written about them put on its lines. */
export function useChanges(
  threads: PluginPullThread[],
  findings: PullFinding[],
  /** The commit the user reviewed, to show only what came after. */
  since: { sha: string | null; on: boolean },
): Changes {
  const { pull, headSha, store } = useReviewTools();
  const all = useFiles(pull, headSha, null);
  const recent = useFiles(pull, headSha, since.sha);
  const shown = since.on ? recent : all;
  const { draft, loading, move } = store;

  const whole = useMemo(() => new Map(all.files.map((file) => [file.path, file])), [all.files]);
  const placed = usePlacedFindings(pull, headSha, findings, whole);
  const notes = useMemo(
    () => notesByFile(threads, placed.findings, draft.comments),
    [draft.comments, placed.findings, threads],
  );
  const read = !all.loading && all.files.length > 0;
  const missing = read ? [...notes.keys()].filter((path) => !whole.has(path)) : [];
  // New commits moved the lines: the comments not sent yet follow theirs.
  const behind = !loading && isBehind(draft, headSha);
  useWholeList(all, behind || since.on || missing.length > 0);
  const complete = read && !all.hasMore;
  const follow = behind && complete;
  useEffect(() => {
    if (follow) move(headSha, all.files);
  }, [all.files, follow, headSha, move]);

  return {
    shown,
    files: useMemo(() => byFolder(shown.files), [shown.files]),
    whole,
    notes,
    strays: complete ? missing : [],
    problems: [
      { error: shown.error, retry: shown.retry },
      ...(since.on ? [{ error: all.error, retry: all.retry }] : []),
      { error: placed.error, retry: placed.retry },
    ].flatMap(({ error, retry }) => (error ? [{ error, retry }] : [])),
  };
}

/** A page after the other, up to what one can scroll through, or all of it when needed. */
function useWholeList(
  { hasMore, loadingMore, loadMore, files, error }: PullFilesRead,
  all: boolean,
): void {
  const wanted = hasMore && !loadingMore && !error && (all || files.length < FILES_AT_ONCE);
  useEffect(() => {
    if (wanted) loadMore();
    // `loadMore` is made on each render; `wanted` turns false while it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
}
