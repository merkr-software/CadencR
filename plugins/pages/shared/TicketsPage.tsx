import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Inbox, MousePointerClick } from "lucide-react";
import { toCadencrError, type CadencrClient } from "@cadencr/tab-sdk";
import { useCadencr, useStorage, useVisibility } from "@cadencr/tab-sdk/react";
import { Button, EmptyState, cn } from "@cadencr/tab-kit";

import { Failure } from "./bits";
import { ShortCache } from "./cache";
import type { Ticket, TicketDetail, TicketGroup, TicketQuery, TicketSource } from "./ticket";
import { TicketPanel } from "./TicketPanel";
import { RowsSkeleton, TicketRows } from "./TicketRows";
import { Toolbar } from "./Toolbar";
import { useLoaded } from "./useLoaded";
import { useMoved } from "./useMoved";
import { useProjectLinks } from "./useProjectLinks";
import { useTicketList, type TicketList } from "./useTicketList";

type Filters = Omit<TicketQuery, "text">;

const DEFAULT_FILTERS: Filters = { status: "open", mine: false, groupId: null };
/** Coming back to the page after this long reads the list again. */
const STALE_AFTER_MS = 5 * 60_000;
const DETAIL_CACHE_MS = 2 * 60_000;

/** The page: a list, a ticket beside it. The same for every tool. */
export function TicketsPage({ source }: { source: TicketSource }): ReactElement {
  const client = useCadencr();
  const groups = useLoaded(useCallback(() => source.groups(), [source]));
  const [selected, setSelected] = useState<Ticket | null>(null);
  const links = useProjectLinks();
  const details = useMemo(() => new ShortCache<TicketDetail>(DETAIL_CACHE_MS, 50), [source]);
  const { query, change } = useQuery(client, groups.value, source.allGroups);
  const askable = query !== null && (source.allGroups || query.groupId !== null);
  const list = useTicketList(source, askable ? query : null);
  useMyCount(client, query, list);
  const { refresh: refreshProjects } = links;
  const { reload, refresh: refreshGroups } = groups;
  /** Projects come and go in Cadencr while the page lives. */
  const refreshPlaces = (): void => {
    refreshGroups();
    refreshProjects();
  };
  useReturn((awayMs) => {
    refreshPlaces();
    if (askable && awayMs > STALE_AFTER_MS) list.refresh();
  });
  // A project's repository changed: its tickets are others, under the same
  // numbers. Drop what is shown and list the groups again.
  const startOver = useCallback(() => {
    setSelected(null);
    reload();
  }, [reload]);
  useMoved(list.error, startOver);

  const onChange = (part: Partial<TicketQuery>): void => {
    setSelected(null);
    change(part);
  };

  if (groups.error)
    return <Failure error={groups.error} tool={source.name} onRetry={groups.reload} />;
  if (!query) return <RowsSkeleton />;
  if (!askable) return <NoGroup source={source} onRetry={reload} />;
  return (
    <div className="@container flex h-full flex-col">
      <Toolbar
        query={query}
        groups={groups.value ?? []}
        groupLabel={source.groupLabel}
        allGroups={source.allGroups}
        refreshing={list.refreshing || list.loading}
        onChange={onChange}
        onRefresh={() => {
          refreshPlaces();
          list.refresh();
        }}
      />
      <div className="flex min-h-0 flex-1">
        <section
          aria-label="Tickets"
          className={cn(
            "h-full w-full shrink-0 border-border @3xl:w-96 @3xl:border-r",
            selected && "hidden @3xl:block",
          )}
        >
          <ListPane
            list={list}
            query={query}
            source={source}
            selectedId={selected?.id ?? null}
            onSelect={setSelected}
          />
        </section>
        <div className={cn("h-full min-w-0 flex-1", !selected && "hidden @3xl:block")}>
          {selected ? (
            <TicketPanel
              key={selected.id}
              client={client}
              source={source}
              ticket={selected}
              group={groups.value?.find((group) => group.id === selected.groupId)}
              links={links}
              details={details}
              onMoved={startOver}
              onBack={() => setSelected(null)}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <EmptyState
                icon={<MousePointerClick aria-hidden />}
                title="Select a ticket"
                description="Read it here, then start a conversation about it."
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function NoGroup({ source, onRetry }: { source: TicketSource; onRetry: () => void }): ReactElement {
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={<Inbox aria-hidden />}
        title={`No ${source.groupLabel} yet`}
        description={`Cadencr has no project with a ${source.name} ${source.groupLabel}.`}
        action={
          <Button size="sm" variant="outline" onClick={onRetry}>
            Look again
          </Button>
        }
      />
    </div>
  );
}

function ListPane({
  list,
  query,
  source,
  selectedId,
  onSelect,
}: {
  list: TicketList;
  query: TicketQuery;
  source: TicketSource;
  selectedId: string | null;
  onSelect: (ticket: Ticket) => void;
}): ReactElement {
  if (list.loading) return <RowsSkeleton />;
  if (list.error && list.tickets.length === 0)
    return <Failure error={list.error} tool={source.name} onRetry={list.refresh} />;
  // An empty page can come before a full one: the list then offers the next.
  if (list.tickets.length === 0 && !list.hasMore)
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          icon={<Inbox aria-hidden />}
          title="No ticket matches"
          description={
            query.text || query.mine ? "Try other words or filters." : "There is nothing here yet."
          }
        />
      </div>
    );
  return (
    <div className="flex h-full flex-col">
      {list.error && (
        <p role="alert" className="border-b border-border px-4 py-2 text-xs text-destructive">
          {list.error.message}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <TicketRows list={list} selectedId={selectedId} onSelect={onSelect} />
      </div>
    </div>
  );
}

/** What the list shows. The filters are remembered, except the search. */
function useQuery(
  client: CadencrClient,
  groups: TicketGroup[] | null,
  allGroups: boolean,
): { query: TicketQuery | null; change: (part: Partial<TicketQuery>) => void } {
  const { value, loading, set } = useStorage<Filters>("filters", DEFAULT_FILTERS);
  const [text, setText] = useState("");
  const query = useMemo(
    () => (groups && !loading ? usableQuery({ ...value, text }, groups, allGroups) : null),
    [allGroups, groups, loading, text, value],
  );
  const change = (part: Partial<TicketQuery>): void => {
    if (!query) return;
    const { text: words, ...filters } = { ...query, ...part };
    setText(words);
    if (part.text !== undefined) return;
    set(filters).catch((error: unknown) => {
      const { message } = toCadencrError(error);
      void client.ui.toast({
        title: "The filters could not be saved",
        description: message,
        variant: "error",
      });
    });
  };
  return { query, change };
}

/** Stored filters may name a group that is gone, and some tools need one. */
export function usableQuery(
  query: TicketQuery,
  groups: { id: string }[],
  allGroups: boolean,
): TicketQuery {
  const known = groups.some((group) => group.id === query.groupId);
  return { ...query, groupId: known ? query.groupId : allGroups ? null : (groups[0]?.id ?? null) };
}

/** The sidebar counter: my open tickets, once the list on screen shows them. */
function useMyCount(client: CadencrClient, query: TicketQuery | null, list: TicketList): void {
  const counts = query?.mine && query.status === "open" && !query.text && !list.loading;
  const count = list.tickets.length;
  const badge = count > 99 ? "99+" : `${count}${list.hasMore ? "+" : ""}`;
  const failed = list.error !== null;
  useEffect(() => {
    if (!counts || failed) return;
    client.ui.setBadge(count === 0 ? null : badge).catch(console.error);
  }, [badge, client, count, counts, failed]);
}

/** Runs `onReturn` when the page is shown again, with how long it was hidden. */
function useReturn(onReturn: (awayMs: number) => void): void {
  const visible = useVisibility();
  const leftAt = useRef<number | null>(null);
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    if (!visible) {
      leftAt.current ??= Date.now();
      return;
    }
    if (leftAt.current === null) return;
    const awayMs = Date.now() - leftAt.current;
    leftAt.current = null;
    latest.current(awayMs);
  }, [visible]);
}
