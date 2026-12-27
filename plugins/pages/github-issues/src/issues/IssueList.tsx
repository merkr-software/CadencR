import { memo, type ReactElement } from "react";
import { MessageSquare, SearchX } from "lucide-react";
import type { ForgeConversation } from "@cadencr/tab-sdk/api";
import { EmptyState, cn } from "@cadencr/tab-kit";

import type { Conversations } from "@/agents/conversations";
import { SUBJECT } from "@/lib/morph";
import { count } from "@/lib/text";
import { ago, exactly } from "@/lib/time";
import { AgentChip } from "@/ui/AgentChip";
import { Avatar } from "@/ui/Avatar";
import { Failure, FailureLine } from "@/ui/Failure";
import { issueMark, Label } from "@/ui/marks";
import { AgentsUnknown, LoadMore, RowGroup, Rows, RowsSkeleton } from "@/ui/rows";
import type { IssueList as List, ListedIssue } from "./queries";

const SHOWN_LABELS = 3;

export const issueId = ({ repository, issue }: ListedIssue): string =>
  `${repository.url} ${issue.number}`;

export function IssueList({
  list,
  everywhere,
  narrowed,
  conversations,
  lastOpened,
  onOpen,
}: {
  list: List;
  everywhere: boolean;
  /** A search or a filter hides some. */
  narrowed: boolean;
  conversations: Conversations;
  lastOpened: string | null;
  onOpen: (item: ListedIssue) => void;
}): ReactElement {
  if (list.loading) return <RowsSkeleton label="Loading issues" />;
  if (list.error && list.items.length === 0)
    return <Failure error={list.error} onRetry={list.refresh} />;
  return (
    <Rows label="Issues">
      {list.error && <FailureLine error={list.error} onRetry={list.refresh} />}
      <AgentsUnknown conversations={conversations} />
      {list.missing.map(({ repository, error }) => (
        <FailureLine
          key={repository.url}
          error={error}
          about={repository.name}
          onRetry={list.refresh}
        />
      ))}
      {list.items.length > 0 ? (
        <RowGroup>
          {list.items.map((item) => (
            <IssueRow
              key={issueId(item)}
              item={item}
              showRepository={everywhere}
              conversations={conversations.of("issue", item.repository, item.issue.number)}
              named={issueId(item) === lastOpened}
              onOpen={onOpen}
            />
          ))}
        </RowGroup>
      ) : (
        <EmptyState
          icon={<SearchX aria-hidden />}
          title={narrowed ? "No issue matches" : "No issue here"}
          description={narrowed ? "Try other words or filters." : "There is none in this state."}
        />
      )}
      {list.hasMore && <LoadMore loading={list.loadingMore} onLoad={list.loadMore} />}
      {everywhere && list.items.length > 0 && (
        <p className="text-xs text-muted-foreground">
          These are the latest of each repository. Choose one to go further back.
        </p>
      )}
    </Rows>
  );
}

const IssueRow = memo(function IssueRow({
  item,
  showRepository,
  conversations,
  named,
  onOpen,
}: {
  item: ListedIssue;
  showRepository: boolean;
  conversations: ForgeConversation[];
  named: boolean;
  onOpen: (item: ListedIssue) => void;
}): ReactElement {
  const { issue, repository } = item;
  const { icon: Icon, name, className } = issueMark(issue.state);
  return (
    <button
      type="button"
      data-row
      data-last={named || undefined}
      onClick={() => onOpen(item)}
      className={cn(
        "flex w-full items-center gap-3 px-4 py-3 text-left outline-none first:rounded-t-lg last:rounded-b-lg",
        "transition-colors duration-150 hover:bg-accent/60",
        "focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      <Icon aria-label={name} className={cn("size-4 shrink-0 self-start mt-0.5", className)} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="truncate text-sm leading-5 font-medium"
            style={named ? SUBJECT : undefined}
          >
            {issue.title}
          </span>
          <span className="hidden items-center gap-1.5 @5xl:flex">
            {issue.labels.slice(0, SHOWN_LABELS).map((label) => (
              <Label key={label.name} label={label} />
            ))}
            {issue.labels.length > SHOWN_LABELS && (
              <span className="text-[11px] text-muted-foreground">
                +{issue.labels.length - SHOWN_LABELS}
              </span>
            )}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {showRepository ? `${repository.name} ` : ""}#{issue.number}
            {issue.author ? ` by ${issue.author.login}` : ""}
          </span>
          <time dateTime={issue.updated_at} title={exactly(issue.updated_at)} className="shrink-0">
            {ago(issue.updated_at)}
          </time>
        </span>
      </span>
      <AgentChip conversations={conversations} />
      <span className="hidden w-12 justify-end @xl:flex">
        {issue.comments > 0 && (
          <span
            title={count(issue.comments, "comment")}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
          >
            <MessageSquare aria-hidden className="size-3.5" />
            {issue.comments}
          </span>
        )}
      </span>
      <span className="flex w-20 shrink-0 justify-end gap-1">
        {issue.assignees.slice(0, 3).map((user) => (
          <Avatar key={user.login} user={user} />
        ))}
      </span>
    </button>
  );
});
