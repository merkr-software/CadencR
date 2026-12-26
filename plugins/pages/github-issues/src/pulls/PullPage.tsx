import { useMemo, useState, type ReactElement } from "react";
import { GitCommitHorizontal } from "lucide-react";
import {
  pluginPagePullImage,
  type ForgeConversation,
  type PluginPullDetail,
  type PluginPullDiscussion,
  type PullFinding,
} from "@cadencr/tab-sdk/api";
import { Button, Tabs, TabsList, TabsTrigger } from "@cadencr/tab-kit";

import { AgentMenu, type AgentTask } from "@/agents/AgentMenu";
import { pullDraft, pullTicket, remoteOf, type PullPurpose } from "@/agents/start";
import type { Start } from "@/agents/useStart";
import { SourceContext, type Source } from "@/discussion/Body";
import { answered, asPageError } from "@/lib/errors";
import { useKeys } from "@/lib/keys";
import { placeOf } from "@/lib/repositories";
import { useOtherTab, usePageShortcut } from "@/lib/shortcuts";
import { count } from "@/lib/text";
import { ReviewContext } from "@/review/context";
import { isEmpty } from "@/review/draft";
import { FilesLens, type StartAt } from "@/review/FilesLens";
import { FinishReview } from "@/review/FinishReview";
import type { DraftReviewStore } from "@/review/useDraftReview";
import { DetailBar, keysOf, type Neighbors } from "@/ui/DetailBar";
import { DetailSkeleton } from "@/ui/DetailSkeleton";
import { Failure } from "@/ui/Failure";
import { Overview } from "./Overview";
import { hasNextStep, NextStep, PullFacts } from "./PullAside";
import { usePull, type ListedPull, type PullRef } from "./queries";
import { isOpen, landable } from "./status";
import type { PullActions } from "./usePullActions";
import { usePullTools } from "./usePullTools";

type Lens = "overview" | "files";

export interface PullPageProps {
  item: ListedPull;
  conversations: ForgeConversation[];
  neighbors: Neighbors;
}

/** One pull request: read it, review it, land it. */
export function PullPage({ item, conversations, neighbors }: PullPageProps): ReactElement {
  const { repository } = item;
  const { number, url, title } = item.pull;
  const pull = useMemo<PullRef>(() => ({ repository, number }), [number, repository]);
  const detail = usePull(pull);
  useKeys(keysOf(neighbors), !detail.data);
  const source = useMemo<Source>(
    () => ({
      repositoryUrl: repository.url,
      loadImage: (src) =>
        answered(pluginPagePullImage(number, { ...placeOf(repository), url: src })),
    }),
    [number, repository],
  );
  const place = `${repository.name} #${number}`;
  if (!detail.data)
    return (
      <div className="flex h-full flex-col">
        <DetailBar neighbors={neighbors} place={place} url={url} />
        {detail.error ? (
          <Failure error={asPageError(detail.error)} onRetry={() => void detail.refetch()} />
        ) : (
          <DetailSkeleton title={title} />
        )}
      </div>
    );
  return (
    <SourceContext value={source}>
      <Opened
        pull={pull}
        detail={detail.data}
        readAgain={async () => (await detail.refetch()).data}
        place={place}
        conversations={conversations}
        neighbors={neighbors}
      />
    </SourceContext>
  );
}

/** Which part is on screen, and the commit whose changes were read. */
function useLens(
  detail: PluginPullDetail,
  readAgain: () => Promise<PluginPullDetail | undefined>,
): {
  lens: Lens;
  startAt: StartAt | null;
  held: string | null;
  show: (next: Lens, at?: StartAt | null) => void;
  /** GitHub has other commits by now. They are shown at once when nothing was read. */
  showLatest: (unread: boolean) => Promise<void>;
} {
  const [lens, setLens] = useState<Lens>("overview");
  const [startAt, setStartAt] = useState<StartAt | null>(null);
  // Once read, the changes stay the same, and so does what a review is about:
  // new commits wait to be asked for.
  const [held, setHeld] = useState<string | null>(null);
  const show = (next: Lens, at: StartAt | null = null): void => {
    setLens(next);
    setStartAt(at);
    if (next === "files") setHeld(detail.head_sha);
  };
  useOtherTab(() => show(lens === "files" ? "overview" : "files"));
  return {
    lens,
    startAt,
    held,
    show,
    showLatest: async (unread) => {
      const now = await readAgain();
      if (now && unread) setHeld(now.head_sha);
    },
  };
}

function Opened({
  pull,
  detail,
  readAgain,
  place,
  conversations,
  neighbors,
}: {
  pull: PullRef;
  detail: PluginPullDetail;
  readAgain: () => Promise<PluginPullDetail | undefined>;
  place: string;
  conversations: ForgeConversation[];
  neighbors: Neighbors;
}): ReactElement {
  const { lens, startAt, held, show, showLatest } = useLens(detail, readAgain);
  const { tools, headSha, store, start, actions, busy, discussion, findings, problems } =
    usePullTools(pull, detail, held, conversations);
  const reading = lens === "files";
  useKeys(reading ? { Escape: () => show("overview") } : keysOf(neighbors));
  const tasks = tasksFor(pull, detail, discussion.data, start);
  return (
    <ReviewContext value={tools}>
      <Tabs
        value={lens}
        onValueChange={(value) => show(value === "files" ? "files" : "overview")}
        className="@container h-full"
      >
        <DetailBar
          neighbors={neighbors}
          place={place}
          title={reading ? detail.title : undefined}
          keys={!reading}
          url={detail.url}
        >
          {isOpen(detail) && (
            <AgentMenu tasks={tasks} repository={pull.repository} start={start} busy={busy} />
          )}
          <ReviewButton
            detail={detail}
            store={store}
            headSha={headSha}
            reading={reading}
            sending={busy === "review"}
            onRead={() => show("files")}
            onSend={actions.sendReview}
          />
        </DetailBar>
        <TabsList aria-label="Views" className="h-9 shrink-0 px-3">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="files">
            Files changed
            <span className="text-muted-foreground tabular-nums">{detail.changed_files}</span>
          </TabsTrigger>
        </TabsList>
        {isOpen(detail) && headSha !== detail.head_sha && (
          <NewCommits commented={store.draft.comments.length > 0} onShow={() => show("files")} />
        )}
        <div className="min-h-0 flex-1">
          {lens === "overview" ? (
            <Overview
              detail={detail}
              draftKey={`pull ${pull.repository.url} ${pull.number}`}
              discussion={discussion.data}
              discussionError={discussion.error ? asPageError(discussion.error) : null}
              onRetryDiscussion={() => void discussion.refetch()}
              busy={busy}
              onComment={actions.comment}
              onChange={(change) => void actions.change(change)}
              onShowThread={(thread) => show("files", { thread })}
              next={
                hasNextStep(detail, conversations) && (
                  <NextStep
                    pull={pull}
                    detail={detail}
                    conversations={conversations}
                    onOpenConversation={start.open}
                    onReadFindings={() => show("files", "first-remark")}
                    busy={busy}
                    actions={actions}
                  />
                )
              }
              facts={<PullFacts detail={detail} />}
            />
          ) : (
            <FilesLens
              detail={detail}
              threads={discussion.data?.threads ?? NO_THREADS}
              findings={findings.data ?? NO_FINDINGS}
              startAt={startAt}
              problems={problems}
              onNewCommits={(unread) => void showLatest(unread)}
            />
          )}
        </div>
      </Tabs>
    </ReviewContext>
  );
}

/** The next step of a review: read the changes, then say what comes of them. */
function ReviewButton({
  detail,
  store,
  headSha,
  reading,
  sending,
  onRead,
  onSend,
}: {
  detail: PluginPullDetail;
  store: DraftReviewStore;
  headSha: string;
  reading: boolean;
  sending: boolean;
  onRead: () => void;
  onSend: PullActions["sendReview"];
}): ReactElement | null {
  if (!isOpen(detail)) return null;
  if (reading || !isEmpty(store.draft))
    return (
      <FinishReview
        store={store}
        headSha={headSha}
        isAuthor={detail.viewer.is_author}
        sending={sending}
        onSend={onSend}
      />
    );
  return <ReadChanges primary={!landable(detail)} onRead={onRead} />;
}

function ReadChanges({ primary, onRead }: { primary: boolean; onRead: () => void }): ReactElement {
  const keys = usePageShortcut("review", onRead);
  return (
    <Button
      size="sm"
      variant={primary ? "default" : "outline"}
      title={`Review changes${keys}`}
      onClick={onRead}
    >
      Review changes
    </Button>
  );
}

const NO_THREADS: PluginPullDiscussion["threads"] = [];
const NO_FINDINGS: PullFinding[] = [];

function NewCommits({
  commented,
  onShow,
}: {
  commented: boolean;
  onShow: () => void;
}): ReactElement {
  return (
    <div
      role="status"
      className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-primary/8 px-4 text-xs"
    >
      <GitCommitHorizontal aria-hidden className="size-4 text-primary" />
      New commits were pushed since you read the changes.
      {commented && " Your comments follow their lines."}
      <Button size="xs" className="ml-auto" onClick={onShow}>
        Show them
      </Button>
    </div>
  );
}

/** What makes sense to ask of an agent now. */
function tasksFor(
  pull: PullRef,
  detail: PluginPullDetail,
  discussion: PluginPullDiscussion | undefined,
  start: Start,
): AgentTask[] {
  const threads = discussion?.threads.filter((thread) => !thread.resolved).length ?? 0;
  const failing = detail.check_runs.filter((check) => check.state === "failing").length;
  const task = (id: PullPurpose, title: string, about: string): AgentTask => ({
    id,
    title,
    about,
    onChoose: () =>
      start.start(
        { kind: "pull", number: detail.number, purpose: id },
        pullDraft(id, detail, remoteOf(detail.url, pull.repository.url)),
        pullTicket(id, detail, discussion),
      ),
  });
  return [
    task("review", "Review it", "You read what it finds here, beside the diff. It posts nothing."),
    ...(threads > 0
      ? [task("address", "Address the comments", `${count(threads, "open thread")} to work on.`)]
      : []),
    ...(failing > 0
      ? [task("checks", "Fix the checks", `${count(failing, "check")} failing.`)]
      : []),
  ];
}
