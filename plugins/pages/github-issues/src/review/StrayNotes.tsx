import type { ReactElement } from "react";

import { NO_NOTES, type FileNotes, type Note } from "./anchors";
import { NoteCard } from "./NoteCard";

/** What was written about files the pull request does not change, or no longer does. */
export function StrayNotes({
  paths,
  notes,
}: {
  paths: string[];
  notes: Map<string, FileNotes>;
}): ReactElement | null {
  if (paths.length === 0) return null;
  return (
    <section aria-label="Other files" className="flex shrink-0 flex-col gap-4 pt-4">
      <h2 className="text-[13px] font-medium">About files that are not in these changes</h2>
      {paths.map((path) => (
        <div key={path} data-file={path} className="flex flex-col gap-3">
          <h3 className="truncate text-[13px] text-muted-foreground" title={path}>
            {path}
          </h3>
          <LooseNotes notes={notes.get(path) ?? NO_NOTES} />
        </div>
      ))}
    </section>
  );
}

/** Notes without their lines, one under the other. */
export function LooseNotes({ notes }: { notes: FileNotes }): ReactElement {
  const all: Note[] = [
    ...notes.findings.map((finding): Note => ({
      kind: "finding",
      id: `finding ${finding.id}`,
      finding,
    })),
    ...notes.threads.map((thread): Note => ({ kind: "thread", id: thread.id, thread })),
    ...notes.drafts.map((draft): Note => ({ kind: "draft", id: draft.id, draft })),
  ];
  return (
    <>
      {all.map((note) => (
        <div key={note.id} className="w-full max-w-3xl">
          <NoteCard note={note} adrift />
        </div>
      ))}
    </>
  );
}
