import { useCallback, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginPullFile } from "@cadencr/tab-sdk/api";
import { Diff, type DiffHunk } from "@cadencr/tab-kit/diff";

import { asPageError } from "@/lib/errors";
import { fileTextOf } from "@/pulls/queries";
import { anchored, placeOfAnchor, type FileNotes, type Note } from "@/review/anchors";
import { useReviewTools } from "@/review/context";
import { NoteCard } from "@/review/NoteCard";
import { hunksOf } from "./hunks";
import { useTarget } from "./useTarget";

const NOTHING: DiffHunk[] = [];
/** The file's name stays above its lines. */
const HEADER_HEIGHT = 40;

export interface FileBodyProps {
  file: PluginPullFile;
  whole: PluginPullFile | null;
  notes: FileNotes;
  split: boolean;
  /** Only what came after a review: the old side is that commit, not the base. */
  partial: boolean;
}

/** The lines of a file, and what was written about them. */
export function FileBody({ file, whole, notes, split, partial }: FileBodyProps): ReactElement {
  const { pull, headSha } = useReviewTools();
  const client = useQueryClient();
  const { path } = file;
  const { target, clear, pick, canPick, picked, isInDiff } = useTarget(
    { name: `${pull.repository.url} ${pull.number} ${headSha} ${path}`, path },
    hunksOf(file),
    whole ? hunksOf(whole) : NOTHING,
    partial,
  );
  const readFile = useCallback(async () => {
    try {
      return await client.fetchQuery(fileTextOf(pull, path, headSha));
    } catch (error) {
      throw new Error(asPageError(error).message, { cause: error });
    }
  }, [client, headSha, path, pull]);
  const { at, adrift } = anchored(notes, target, isInDiff);
  const card = (note: Note, adriftHere = false): ReactElement => (
    <NoteCard key={note.id} note={note} adrift={adriftHere} onDone={clear} />
  );
  return (
    <>
      {adrift.length > 0 && (
        <div className="flex flex-col gap-3 border-b border-border bg-surface-sunken p-3">
          {adrift.map((note) => card(note, true))}
        </div>
      )}
      <Diff
        path={path}
        patch={file.patch ?? ""}
        split={split}
        wrap
        notes={[...at].map(([anchor, here]) => ({
          ...placeOfAnchor(anchor),
          children: (
            <div className="flex max-w-3xl flex-col gap-3 px-4 py-3 font-sans">
              {here.map((note) => card(note))}
            </div>
          ),
        }))}
        picked={picked}
        canPick={canPick}
        onPick={pick}
        readFile={readFile}
        stickyTop={HEADER_HEIGHT}
      />
    </>
  );
}
