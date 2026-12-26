import { useState, type ReactElement, type ReactNode } from "react";
import { CheckCheck, ChevronRight, LoaderCircle, RotateCcw } from "lucide-react";
import type { PluginPullThread } from "@cadencr/tab-sdk/api";
import { Button, cn } from "@cadencr/tab-kit";

import { CommentBlock } from "@/discussion/Comment";
import { Composer } from "@/discussion/Composer";
import { count } from "@/lib/text";
import { useDraftText } from "@/lib/useDraftText";
import { useReviewTools } from "./context";

/** A discussion on lines. Resolved ones fold to a line. */
export function Thread({
  thread,
  place,
}: {
  thread: PluginPullThread;
  /** Where it is, when it is not drawn on its lines. */
  place?: ReactNode;
}): ReactElement {
  // Folded once it is resolved, until it is asked for.
  const [shown, setShown] = useState(false);
  const open = !thread.resolved || shown;
  const [first] = thread.comments;
  return (
    <section
      data-thread={thread.id}
      aria-label={`Thread on ${thread.path}`}
      className="scroll-m-28 overflow-hidden rounded-lg border border-border bg-card font-sans"
    >
      {place}
      {thread.resolved && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setShown(!shown)}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRight
            aria-hidden
            className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")}
          />
          <CheckCheck aria-hidden className="size-3.5 text-acc-green" />
          <span className="truncate">
            Resolved, {count(thread.comments.length, "comment")}
            {first?.author ? `, started by ${first.author.login}` : ""}
          </span>
        </button>
      )}
      {open && (
        <div className="flex flex-col gap-4 p-3">
          {thread.comments.map((comment) => (
            <CommentBlock key={comment.id} comment={comment} small />
          ))}
          <ThreadActions thread={thread} />
        </div>
      )}
    </section>
  );
}

function ThreadActions({ thread }: { thread: PluginPullThread }): ReactElement | null {
  const { busy, reply, resolve } = useReviewTools();
  const [writing, setWriting] = useState(false);
  const [text, setText] = useDraftText(`thread ${thread.id}`);
  const settling = busy === `resolve ${thread.id}`;
  if (!thread.can_reply && !thread.can_resolve) return null;
  const settle = thread.can_resolve && (
    <Button
      size="xs"
      variant={writing ? "ghost" : "outline"}
      disabled={busy !== null}
      onClick={() => void resolve(thread, !thread.resolved)}
    >
      {settling ? (
        <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
      ) : thread.resolved ? (
        <RotateCcw aria-hidden />
      ) : (
        <CheckCheck aria-hidden />
      )}
      {thread.resolved ? "Reopen" : "Resolve"}
    </Button>
  );
  if (!writing && !text)
    return (
      <div className="flex items-center gap-2 pl-9">
        {thread.can_reply && (
          <Button size="xs" variant="outline" onClick={() => setWriting(true)}>
            Reply
          </Button>
        )}
        {settle}
      </div>
    );
  const send = async (): Promise<void> => {
    if (!(await reply(thread, text))) return;
    setText("");
    setWriting(false);
  };
  return (
    <div className="pl-9">
      <Composer
        compact
        autoFocus={writing}
        label="Your reply"
        placeholder="Reply in Markdown"
        value={text}
        onChange={setText}
        send="Reply"
        busy={busy === `reply ${thread.id}`}
        onSend={() => void send()}
        onCancel={() => {
          setText("");
          setWriting(false);
        }}
        actions={settle}
      />
    </div>
  );
}
