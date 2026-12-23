import { memo, useCallback, useRef, type KeyboardEvent, type ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { Button, Skeleton, cn } from "@cadencr/tab-kit";

import { StatusIcon, ago } from "./bits";
import type { Ticket } from "./ticket";
import type { TicketList } from "./useTicketList";

/** The list. Arrows move through it, and moving selects, like a mail client. */
export function TicketRows({
  list,
  selectedId,
  onSelect,
}: {
  list: TicketList;
  selectedId: string | null;
  onSelect: (ticket: Ticket) => void;
}): ReactElement {
  const { tickets, hasMore, loadingMore, loadMore } = list;
  const virtuoso = useRef<VirtuosoHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const move = useCallback(
    (event: KeyboardEvent) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const index = tickets.findIndex((ticket) => ticket.id === selectedId) + step;
      const next = tickets[index];
      if (!next) return;
      onSelect(next);
      virtuoso.current?.scrollIntoView({
        index,
        done: () =>
          root.current?.querySelector<HTMLElement>(`[data-ticket-index="${index}"]`)?.focus(),
      });
    },
    [onSelect, selectedId, tickets],
  );
  return (
    <div ref={root} className="h-full" onKeyDown={move}>
      <Virtuoso
        ref={virtuoso}
        data={tickets}
        computeItemKey={(_, ticket) => ticket.id}
        increaseViewportBy={400}
        itemContent={(index, ticket) => (
          <Row
            ticket={ticket}
            index={index}
            selected={ticket.id === selectedId}
            onSelect={onSelect}
          />
        )}
        components={{ Footer: hasMore ? Footer : undefined }}
        context={{ loadingMore, loadMore }}
      />
    </div>
  );
}

interface FooterContext {
  loadingMore: boolean;
  loadMore: () => void;
}

/** Asked for, never automatic: each page is a request the tool counts. */
function Footer({ context }: { context?: FooterContext }): ReactElement {
  return (
    <div className="flex justify-center p-3">
      <Button
        size="sm"
        variant="outline"
        disabled={context?.loadingMore}
        onClick={context?.loadMore}
      >
        {context?.loadingMore && <Loader2 aria-hidden className="motion-safe:animate-spin" />}
        {context?.loadingMore ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}

const Row = memo(function Row({
  ticket,
  index,
  selected,
  onSelect,
}: {
  ticket: Ticket;
  index: number;
  selected: boolean;
  onSelect: (ticket: Ticket) => void;
}): ReactElement {
  return (
    <button
      type="button"
      data-ticket={ticket.key}
      data-ticket-index={index}
      aria-current={selected || undefined}
      onClick={() => onSelect(ticket)}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1 border-b border-border/60 px-4 py-2.5 text-left outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <StatusIcon status={ticket.status} />
        <span className="font-mono">{ticket.key}</span>
        <span className="truncate">{ticket.status.name}</span>
        <span className="ml-auto shrink-0">{ago(ticket.updatedAt)}</span>
      </span>
      <span className="line-clamp-2 text-[13px] leading-snug">{ticket.title}</span>
      {(ticket.assignee || ticket.labels.length > 0) && (
        <span className="truncate text-[11px] text-muted-foreground">
          {[ticket.assignee, ...ticket.labels].filter(Boolean).join(" · ")}
        </span>
      )}
    </button>
  );
});

export function RowsSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Loading tickets" className="flex flex-col">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2 border-b border-border/60 px-4 py-3">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-full max-w-72" />
        </div>
      ))}
    </div>
  );
}
