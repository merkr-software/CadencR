import type { ReactElement } from "react";
import { Check, FileCode, MessageSquare, OctagonAlert, Undo2 } from "lucide-react";
import type {
  PluginPullDiscussion,
  PluginPullReview,
  PluginPullReviewState,
  PluginPullThread,
} from "@cadencr/tab-sdk/api";
import { Button, cn } from "@cadencr/tab-kit";
import { Diff } from "@cadencr/tab-kit/diff";

import { tailOf } from "@/diff/hunks";
import { splitPath } from "@/lib/text";
import { Thread } from "@/review/Thread";
import { Avatar } from "@/ui/Avatar";
import { Body } from "./Body";
import { Byline, CommentBlock } from "./Comment";
import { timelineOf } from "./moments";

const REVIEWS: Record<
  PluginPullReviewState,
  { did: string; icon: typeof Check; className: string }
> = {
  approved: { did: "approved", icon: Check, className: "text-acc-green" },
  changes_requested: {
    did: "asked for changes",
    icon: OctagonAlert,
    className: "text-acc-orange",
  },
  commented: { did: "reviewed", icon: MessageSquare, className: "text-muted-foreground" },
  dismissed: { did: "had their review dismissed", icon: Undo2, className: "text-muted-foreground" },
};

export function Timeline({
  discussion,
  onShow,
}: {
  discussion: PluginPullDiscussion;
  /** Goes to a thread in the changes. */
  onShow: (thread: PluginPullThread) => void;
}): ReactElement {
  return (
    <div className="flex flex-col gap-6">
      {discussion.truncated && (
        <p className="text-xs text-muted-foreground">
          This discussion is long: only its latest part is shown here.
        </p>
      )}
      {timelineOf(discussion).map((moment) => {
        switch (moment.kind) {
          case "comment":
            return <CommentBlock key={moment.id} comment={moment.comment} />;
          case "review":
            return <Review key={moment.id} review={moment.review} />;
          case "thread":
            return (
              <Thread
                key={moment.id}
                thread={moment.thread}
                place={<Place thread={moment.thread} onShow={() => onShow(moment.thread)} />}
              />
            );
        }
      })}
    </div>
  );
}

function Review({ review }: { review: PluginPullReview }): ReactElement {
  const { did, icon: Icon, className } = REVIEWS[review.state];
  return (
    <article className="group/comment flex gap-3">
      <span className="relative shrink-0 self-start">
        <Avatar user={review.author} size="lg" />
        <span className="absolute -right-1 -bottom-1 inline-flex size-4 items-center justify-center rounded-full bg-background">
          <Icon aria-hidden className={cn("size-3.5", className)} />
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <Byline author={review.author} did={did} at={review.submitted_at} url={review.url} />
        {review.body_markdown.trim() && (
          <Body text={review.body_markdown} className="max-w-[75ch] text-[13px]" />
        )}
      </div>
    </article>
  );
}

/** The last lines of code a thread is about. */
const LINES = 4;

function Place({ thread, onShow }: { thread: PluginPullThread; onShow: () => void }): ReactElement {
  const { folder, name } = splitPath(thread.path);
  return (
    <>
      <div className="flex items-center gap-2 border-b border-border py-1 pr-1.5 pl-3 text-xs">
        <span className="min-w-0 flex-1 truncate" title={thread.path}>
          <span className="text-muted-foreground">{folder}</span>
          <span className="font-medium">{name}</span>
          {thread.outdated && <span className="text-muted-foreground">, changed since</span>}
        </span>
        <Button size="xs" variant="ghost" onClick={onShow}>
          <FileCode aria-hidden />
          Show in the changes
        </Button>
      </div>
      {!thread.resolved && (
        <Diff
          path={thread.path}
          patch={tailOf(thread.diff_hunk, LINES)}
          wrap
          className="overflow-hidden border-b border-border"
        />
      )}
    </>
  );
}
