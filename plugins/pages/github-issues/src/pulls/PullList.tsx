import type { ReactElement } from "react";
import { CircleCheckBig, SearchX } from "lucide-react";
import { EmptyState } from "@cadencr/tab-kit";

import type { Conversations } from "@/agents/conversations";
import { Failure, FailureLine } from "@/ui/Failure";
import { AgentsUnknown, LoadMore, RowGroup, Rows, RowsSkeleton } from "@/ui/rows";
import { PullRow } from "./PullRow";
import type { ListedPull, PullList as List } from "./queries";
import { grouped, type PullGroup } from "./status";

const GROUPS: { id: PullGroup; title: string }[] = [
  { id: "waiting", title: "Waiting for you" },
  { id: "yours", title: "Yours" },
  { id: "others", title: "Everyone else’s" },
];

export const pullId = ({ repository, pull }: ListedPull): string =>
  `${repository.url} ${pull.number}`;

/** The rows from top to bottom, as they are shown. */
export function inOrder(items: ListedPull[]): ListedPull[] {
  const groups = grouped(items);
  return GROUPS.flatMap(({ id }) => groups[id]);
}

export function PullList({
  list,
  repository,
  filtered,
  open,
  conversations,
  lastOpened,
  onOpen,
}: {
  list: List;
  /** Its name; `null` for all of them, where only what involves the user is shown. */
  repository: string | null;
  /** A search narrows it. */
  filtered: boolean;
  /** Open ones are grouped by who has the next step; the others are one list. */
  open: boolean;
  conversations: Conversations;
  lastOpened: string | null;
  onOpen: (item: ListedPull) => void;
}): ReactElement {
  if (list.loading) return <RowsSkeleton label="Loading pull requests" />;
  if (list.error && list.items.length === 0)
    return <Failure error={list.error} onRetry={list.refresh} />;
  const everywhere = repository === null;
  const groups = grouped(list.items);
  const row = (item: ListedPull): ReactElement => (
    <PullRow
      key={pullId(item)}
      item={item}
      showRepository={everywhere}
      conversations={conversations.of("pull", item.repository, item.pull.number)}
      named={pullId(item) === lastOpened}
      onOpen={onOpen}
    />
  );
  return (
    <Rows label="Pull requests">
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
      {open && !filtered && groups.waiting.length === 0 && <NothingWaits repository={repository} />}
      {!open || filtered
        ? list.items.length > 0 && <RowGroup>{list.items.map(row)}</RowGroup>
        : GROUPS.map(
            ({ id, title }) =>
              groups[id].length > 0 && (
                <RowGroup
                  key={id}
                  title={id === "others" && everywhere ? "Others you follow" : title}
                  total={groups[id].length}
                >
                  {groups[id].map(row)}
                </RowGroup>
              ),
          )}
      {list.items.length === 0 && (!open || filtered) && (
        <EmptyState
          icon={<SearchX aria-hidden />}
          title="No pull request matches"
          description={filtered ? "Try other words." : "There is none in this state."}
        />
      )}
      {list.hasMore && <LoadMore loading={list.loadingMore} onLoad={list.loadMore} />}
      {everywhere && (
        <p className="text-xs text-muted-foreground">
          Only what involves you is shown here. Choose a repository to see everyone’s.
        </p>
      )}
    </Rows>
  );
}

/** The good news deserves its own line. */
function NothingWaits({ repository }: { repository: string | null }): ReactElement {
  return (
    <p className="flex items-center gap-2.5 text-[15px] font-semibold">
      <CircleCheckBig aria-hidden className="size-5 text-acc-green" />
      No review waits for you{repository && ` in ${repository}`}
    </p>
  );
}
