import { useState, type ReactElement } from "react";
import { PenLine, Trash2 } from "lucide-react";
import { Button } from "@cadencr/tab-kit";

import { Body } from "@/discussion/Body";
import { Composer } from "@/discussion/Composer";
import { shortSha } from "@/lib/text";
import { useDraftText } from "@/lib/useDraftText";
import { useReviewTools } from "./context";
import { linesOf, type DraftComment, type Lines } from "./draft";

/** Lines someone picked to write about. */
export interface Target extends Lines {
  path: string;
}

/** A new comment on lines: it joins the review, nothing is sent yet. */
export function NewDraft({ target, onDone }: { target: Target; onDone: () => void }): ReactElement {
  const { pull, store, headSha } = useReviewTools();
  const place = `${target.path} ${target.side} ${target.line}`;
  const [text, setText] = useDraftText(`${pull.repository.url} ${pull.number} ${place}`);
  const done = (): void => {
    setText("");
    onDone();
  };
  return (
    <div className="font-sans">
      <Composer
        compact
        autoFocus
        label={`Comment on ${linesOf(target)}`}
        placeholder={`Comment on ${linesOf(target)}`}
        value={text}
        onChange={setText}
        send="Add to my review"
        busy={false}
        onSend={() => {
          store.put(
            { id: crypto.randomUUID(), ...target, body: text, headSha, lost: false },
            headSha,
          );
          done();
        }}
        onCancel={done}
      />
    </div>
  );
}

/** A comment of the review being written. */
export function Draft({ comment }: { comment: DraftComment }): ReactElement {
  const { store, headSha } = useReviewTools();
  // Kept while it is written: leaving the changes a moment does not undo it.
  const [text, setText] = useDraftText(`edit ${comment.id}`);
  const [editing, setEditing] = useState(text !== "");
  const done = (): void => {
    setText("");
    setEditing(false);
  };
  if (editing)
    return (
      <div className="font-sans">
        <Composer
          compact
          autoFocus
          label="Your comment"
          placeholder="Your comment"
          value={text}
          onChange={setText}
          send="Save"
          busy={false}
          onSend={() => {
            store.put({ ...comment, body: text }, headSha);
            done();
          }}
          onCancel={done}
        />
      </div>
    );
  return (
    <section
      aria-label="Your comment, not sent yet"
      className="flex flex-col gap-1.5 rounded-lg border border-dashed border-primary/60 bg-card p-3 font-sans"
    >
      <div className="flex items-center gap-2 text-xs">
        <span className="font-medium">You</span>
        <span className="text-muted-foreground">
          {comment.lost
            ? `${linesOf(comment)} at ${shortSha(comment.headSha)}, not in these changes: goes in your review’s text`
            : "not sent yet"}
        </span>
        <span className="ml-auto flex gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Edit"
            title="Edit"
            onClick={() => {
              setText(comment.body);
              setEditing(true);
            }}
          >
            <PenLine aria-hidden />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Delete"
            title="Delete"
            onClick={() => store.remove(comment.id)}
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      </div>
      <Body text={comment.body} className="max-w-[75ch] text-[13px]" />
    </section>
  );
}
