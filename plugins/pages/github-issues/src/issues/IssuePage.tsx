import { useMemo, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import {
  pluginPageIssueComment,
  pluginPageIssueImage,
  pluginPageIssueState,
  type ForgeConversation,
  type PluginIssueDetail,
} from "@cadencr/tab-sdk/api";
import { Button, Skeleton } from "@cadencr/tab-kit";

import { AgentMenu, type AgentTask } from "@/agents/AgentMenu";
import { AgentPanel } from "@/agents/AgentPanel";
import { issueDraft, issueTicket } from "@/agents/start";
import { useStart } from "@/agents/useStart";
import { Body, SourceContext, type Source } from "@/discussion/Body";
import { CommentBlock } from "@/discussion/Comment";
import { Composer } from "@/discussion/Composer";
import { answered, asPageError } from "@/lib/errors";
import { useKeys } from "@/lib/keys";
import { SUBJECT } from "@/lib/morph";
import { placeOf } from "@/lib/repositories";
import { ago, exactly } from "@/lib/time";
import { useAct, type Act } from "@/lib/useAct";
import { useDraftText } from "@/lib/useDraftText";
import { Block } from "@/ui/aside";
import { Avatar } from "@/ui/Avatar";
import { DetailBar, keysOf, type Neighbors } from "@/ui/DetailBar";
import { DetailGrid } from "@/ui/DetailGrid";
import { DetailSkeleton } from "@/ui/DetailSkeleton";
import { Failure, FailureLine } from "@/ui/Failure";
import { issueMark, Label, StatePill } from "@/ui/marks";
import {
  readIssueAgain,
  useIssue,
  useIssueComments,
  type IssueRef,
  type ListedIssue,
} from "./queries";

/** One issue: read it, answer it, or have an agent work on it. */
export function IssuePage({
  item,
  conversations,
  neighbors,
}: {
  item: ListedIssue;
  conversations: ForgeConversation[];
  neighbors: Neighbors;
}): ReactElement {
  const { repository } = item;
  const { number, url, title } = item.issue;
  const ref = useMemo<IssueRef>(() => ({ repository, number }), [number, repository]);
  const issue = useIssue(ref);
  const comments = useIssueComments(ref);
  const act = useAct(`issue ${repository.url} ${number}`);
  const start = useStart(repository, act);
  useKeys(keysOf(neighbors));
  const source = useMemo<Source>(
    () => ({
      repositoryUrl: repository.url,
      loadImage: (src) =>
        answered(pluginPageIssueImage(number, { ...placeOf(repository), url: src })),
    }),
    [number, repository],
  );
  const { data } = issue;
  // What was said there matters as much as the issue: it is waited for.
  const tasks: AgentTask[] =
    data && !comments.isPending
      ? [
          {
            id: "work",
            title: "Work on it",
            about: "It reads the issue and proposes a plan first.",
            onChoose: () =>
              start.start(
                { kind: "issue", number, purpose: "work" },
                issueDraft(number),
                issueTicket(data, comments.data),
              ),
          },
        ]
      : [];
  return (
    <SourceContext value={source}>
      <div className="@container flex h-full flex-col">
        <DetailBar neighbors={neighbors} place={`${repository.name} #${number}`} url={url}>
          <AgentMenu primary tasks={tasks} repository={repository} start={start} busy={act.busy} />
        </DetailBar>
        {!data ? (
          issue.error ? (
            <Failure error={asPageError(issue.error)} onRetry={() => void issue.refetch()} />
          ) : (
            <DetailSkeleton title={title} />
          )
        ) : (
          <div className="min-h-0 flex-1">
            <DetailGrid
              heading={<Heading issue={data} />}
              next={
                conversations.length > 0 && (
                  <Block title="Agents">
                    <AgentPanel conversations={conversations} onOpen={start.open} />
                  </Block>
                )
              }
              facts={<Facts issue={data} />}
            >
              {data.body_markdown.trim() ? (
                <Body text={data.body_markdown} className="max-w-[75ch]" />
              ) : (
                <p className="text-[13px] text-muted-foreground">No description.</p>
              )}
              <Discussion subject={ref} issue={data} comments={comments} act={act} />
            </DetailGrid>
          </div>
        )}
      </div>
    </SourceContext>
  );
}

function Heading({ issue }: { issue: PluginIssueDetail }): ReactElement {
  return (
    <>
      <h1 className="w-fit text-xl leading-7 font-semibold text-balance" style={SUBJECT}>
        {issue.title}
      </h1>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-muted-foreground">
        <StatePill mark={issueMark(issue.state)} />
        <span className="flex items-center gap-1.5">
          <Avatar user={issue.author} size="sm" />
          <span className="font-medium text-foreground">{issue.author?.login ?? "Someone"}</span>
          <time dateTime={issue.created_at} title={exactly(issue.created_at)}>
            {ago(issue.created_at)}
          </time>
        </span>
      </div>
    </>
  );
}

function Facts({ issue }: { issue: PluginIssueDetail }): ReactElement {
  return (
    <>
      <Block title="Assigned to">
        {issue.assignees.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nobody</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {issue.assignees.map((user) => (
              <li key={user.login} className="flex items-center gap-2 text-[13px]">
                <Avatar user={user} size="sm" />
                <span className="truncate">{user.login}</span>
              </li>
            ))}
          </ul>
        )}
      </Block>
      {issue.labels.length > 0 && (
        <Block title="Labels">
          <div className="flex flex-wrap gap-1.5">
            {issue.labels.map((label) => (
              <Label key={label.name} label={label} />
            ))}
          </div>
        </Block>
      )}
      {issue.milestone && (
        <Block title="Milestone">
          <p className="text-[13px]">{issue.milestone}</p>
        </Block>
      )}
    </>
  );
}

function Discussion({
  subject: ref,
  issue,
  comments,
  act: { busy, run },
}: {
  subject: IssueRef;
  issue: PluginIssueDetail;
  comments: ReturnType<typeof useIssueComments>;
  act: Act;
}): ReactElement {
  const queries = useQueryClient();
  const [text, setText] = useDraftText(`issue ${ref.repository.url} ${ref.number}`);
  const place = placeOf(ref.repository);
  const write = (name: string, failure: string, work: () => Promise<unknown>): Promise<boolean> =>
    run(name, failure, async () => {
      await work();
      await readIssueAgain(queries, ref);
    });
  const written = text.trim() !== "";
  const send = async (): Promise<boolean> => {
    const sent = await write("comment", "Your comment could not be sent", () =>
      pluginPageIssueComment(ref.number, { body: text }, place),
    );
    if (sent) setText("");
    return sent;
  };
  const next = issue.state === "open" ? "closed" : "open";
  const change = async (): Promise<void> => {
    // What is written goes first, so it is never left behind.
    if (written && !(await send())) return;
    await write("state", "GitHub did not change its state", () =>
      pluginPageIssueState(ref.number, { state: next }, place),
    );
  };
  return (
    <section aria-label="Discussion" className="flex flex-col gap-6 border-t border-border pt-6">
      {comments.error && (
        <FailureLine error={asPageError(comments.error)} onRetry={() => void comments.refetch()} />
      )}
      {comments.isPending && (
        <div role="status" aria-label="Loading the comments" className="flex gap-3">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-16 flex-1" />
        </div>
      )}
      {comments.data?.truncated && (
        <p className="text-xs text-muted-foreground">
          This discussion is long: only its latest part is shown here.
        </p>
      )}
      {comments.data?.comments.map((comment) => (
        <CommentBlock key={comment.id} comment={comment} />
      ))}
      <Composer
        label="Your comment"
        placeholder="Comment in Markdown"
        value={text}
        onChange={setText}
        send="Comment"
        busy={busy === "comment"}
        onSend={() => void send()}
        actions={
          <Button
            size="xs"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void change()}
          >
            {busy === "state" && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
            {written
              ? `Comment and ${next === "closed" ? "close" : "reopen"}`
              : `${next === "closed" ? "Close" : "Reopen"} the issue`}
          </Button>
        }
      />
    </section>
  );
}
