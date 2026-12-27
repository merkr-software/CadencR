import type { ReactElement, ReactNode } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import type {
  PluginPullChangeKind,
  PluginPullDetail,
  PluginPullDiscussion,
  PluginPullThread,
} from "@cadencr/tab-sdk/api";
import { Button, Skeleton } from "@cadencr/tab-kit";

import { Body } from "@/discussion/Body";
import { Composer } from "@/discussion/Composer";
import { Timeline } from "@/discussion/Timeline";
import type { PageError } from "@/lib/errors";
import { SUBJECT } from "@/lib/morph";
import { ago, exactly } from "@/lib/time";
import { useDraftText } from "@/lib/useDraftText";
import { Avatar } from "@/ui/Avatar";
import { DetailGrid } from "@/ui/DetailGrid";
import { FailureLine } from "@/ui/Failure";
import { pullMark, StatePill } from "@/ui/marks";

export interface OverviewProps {
  detail: PluginPullDetail;
  /** Names what is typed here and not sent. */
  draftKey: string;
  discussion: PluginPullDiscussion | undefined;
  discussionError: PageError | null;
  onRetryDiscussion: () => void;
  busy: string | null;
  onComment: (body: string) => Promise<boolean>;
  onChange: (change: PluginPullChangeKind) => void;
  onShowThread: (thread: PluginPullThread) => void;
  /** What is left to do before it lands. */
  next: ReactNode;
  facts: ReactNode;
}

/** What it is for, what was said, and whether it can land. */
export function Overview(props: OverviewProps): ReactElement {
  const { detail, discussion, discussionError, busy } = props;
  return (
    <>
      <DetailGrid
        heading={
          <>
            <h1 className="w-fit text-xl leading-7 font-semibold text-balance" style={SUBJECT}>
              {detail.title}
            </h1>
            <PullByline detail={detail} />
          </>
        }
        next={props.next}
        facts={props.facts}
      >
        {detail.body_markdown.trim() ? (
          <Body text={detail.body_markdown} className="max-w-[75ch]" />
        ) : (
          <p className="text-[13px] text-muted-foreground">No description.</p>
        )}
        <section
          aria-label="Discussion"
          className="flex flex-col gap-6 border-t border-border pt-6"
        >
          {discussionError && (
            <FailureLine error={discussionError} onRetry={props.onRetryDiscussion} />
          )}
          {discussion ? (
            <Timeline discussion={discussion} onShow={props.onShowThread} />
          ) : (
            !discussionError && (
              <div role="status" aria-label="Loading the discussion" className="flex gap-3">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-16 flex-1" />
              </div>
            )
          )}
          <NewComment {...props} />
        </section>
      </DetailGrid>
      <p className="sr-only" aria-live="polite">
        {busy ? "Working…" : ""}
      </p>
    </>
  );
}

function PullByline({ detail }: { detail: PluginPullDetail }): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-muted-foreground">
      <StatePill mark={pullMark(detail.state)} />
      <span className="flex items-center gap-1.5">
        <Avatar user={detail.author} size="sm" />
        <span className="font-medium text-foreground">{detail.author?.login ?? "Someone"}</span>
        <time dateTime={detail.created_at} title={exactly(detail.created_at)}>
          {ago(detail.created_at)}
        </time>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
        <Branch name={detail.head_branch} />
        <ArrowRight aria-label="into" className="size-3.5 shrink-0" />
        <Branch name={detail.base_branch} />
      </span>
    </div>
  );
}

function Branch({ name }: { name: string }): ReactElement {
  return (
    <span title={name} className="max-w-72 truncate rounded bg-accent px-1.5 py-0.5">
      {name}
    </span>
  );
}

/** A comment for the whole of it, and what to do with it besides merging. */
function NewComment({ detail, draftKey, busy, onComment, onChange }: OverviewProps): ReactElement {
  const [text, setText] = useDraftText(draftKey);
  const written = text.trim() !== "";
  const send = async (): Promise<boolean> => {
    const sent = await onComment(text);
    if (sent) setText("");
    return sent;
  };
  /** What is written goes first, so it is never left behind. */
  const sendThen = async (change: PluginPullChangeKind): Promise<void> => {
    if (!written || (await send())) onChange(change);
  };
  const act = (
    change: PluginPullChangeKind,
    label: string,
    run = (): void => onChange(change),
  ): ReactElement => (
    <Button size="xs" variant="outline" disabled={busy !== null} onClick={run}>
      {busy === change && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
      {label}
    </Button>
  );
  return (
    <Composer
      label="Your comment"
      placeholder="Comment in Markdown"
      value={text}
      onChange={setText}
      send="Comment"
      busy={busy === "comment"}
      onSend={() => void send()}
      actions={
        detail.can_update && (
          <>
            {detail.state === "draft" && act("ready", "Ready for review")}
            {detail.state === "open" && detail.viewer.is_author && act("draft", "Back to draft")}
            {(detail.state === "open" || detail.state === "draft") &&
              act("close", written ? "Comment and close" : "Close", () => void sendThen("close"))}
            {detail.state === "closed" &&
              act(
                "reopen",
                written ? "Comment and reopen" : "Reopen",
                () => void sendThen("reopen"),
              )}
          </>
        )
      }
    />
  );
}
