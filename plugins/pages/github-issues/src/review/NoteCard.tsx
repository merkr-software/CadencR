import type { ReactElement } from "react";

import type { Note } from "./anchors";
import { Draft, NewDraft } from "./DraftCard";
import { Finding } from "./Finding";
import { Thread } from "./Thread";

/** Whatever was written on a line. `adrift`: its line is not on screen, so it says which. */
export function NoteCard({
  note,
  adrift,
  onDone,
}: {
  note: Note;
  adrift: boolean;
  /** The box of a new comment is closed. */
  onDone?: () => void;
}): ReactElement {
  switch (note.kind) {
    case "thread":
      return <Thread thread={note.thread} place={adrift ? <Elsewhere note={note} /> : null} />;
    case "draft":
      return <Draft comment={note.draft} />;
    case "finding":
      return <Finding finding={note.finding} place={adrift} />;
    case "new":
      return (
        <NewDraft
          key={`${note.target.side} ${note.target.line}`}
          target={note.target}
          onDone={() => onDone?.()}
        />
      );
  }
}

function Elsewhere({ note }: { note: Extract<Note, { kind: "thread" }> }): ReactElement {
  const { line, outdated } = note.thread;
  return (
    <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
      {outdated || line == null ? "On lines that changed since" : `On line ${line}, not shown here`}
    </p>
  );
}
