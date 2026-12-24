import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ShortCache } from "./cache";
import { asTicketError } from "./errors";
import type { Ticket, TicketError, TicketPage, TicketQuery, TicketSource } from "./ticket";

const CACHE_MS = 60_000;
const CACHED_QUERIES = 20;

export interface TicketList {
  tickets: Ticket[];
  /** The first page of this query is on its way; `tickets` is then empty. */
  loading: boolean;
  /** The list on screen is being read again. */
  refreshing: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: TicketError | null;
  refresh: () => void;
  loadMore: () => void;
}

interface State {
  key: string;
  page: TicketPage | null;
  busy: "first" | "refresh" | "more" | null;
  error: TicketError | null;
}

const EMPTY: Ticket[] = [];

/** The tickets matching `query`, a page at a time. `null` while nothing can be asked yet. */
export function useTicketList(source: TicketSource, query: TicketQuery | null): TicketList {
  const cache = useMemo(() => new ShortCache<TicketPage>(CACHE_MS, CACHED_QUERIES), [source]);
  const key = query ? JSON.stringify(query) : "";
  const [state, setState] = useState<State>({ key: "", page: null, busy: null, error: null });
  // Only the last request answers: a slow page of an older query is dropped.
  const turn = useRef(0);

  const read = useCallback(
    (busy: NonNullable<State["busy"]>, current: TicketPage | null) => {
      if (!query) return;
      const mine = ++turn.current;
      const kept = busy === "first" ? null : current;
      setState({ key, page: kept, busy, error: null });
      source.list(query, busy === "more" ? (current?.next ?? null) : null).then(
        (page) => {
          if (mine !== turn.current) return;
          const next = busy === "more" && current ? append(current, page) : page;
          cache.set(key, next);
          setState({ key, page: next, busy: null, error: null });
        },
        (error: unknown) => {
          if (mine === turn.current)
            setState({ key, page: kept, busy: null, error: asTicketError(error) });
        },
      );
    },
    // `key` stands for `query`, which callers build on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cache, key, source],
  );

  useEffect(() => {
    if (!key) return;
    const cached = cache.get(key);
    if (!cached) {
      read("first", null);
      return;
    }
    turn.current += 1;
    setState({ key, page: cached, busy: null, error: null });
  }, [cache, key, read]);

  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  // Between a new query and the effect above, the old answer must not show.
  const page = state.key === key ? state.page : null;
  const settled = state.key === key;
  return {
    tickets: page?.tickets ?? EMPTY,
    loading: key !== "" && (!settled || state.busy === "first"),
    refreshing: settled && state.busy === "refresh",
    loadingMore: settled && state.busy === "more",
    hasMore: page?.next != null,
    error: settled ? state.error : null,
    refresh: useCallback(() => read(page ? "refresh" : "first", page), [page, read]),
    loadMore: useCallback(() => {
      if (page?.next != null && state.busy === null) read("more", page);
    }, [page, read, state.busy]),
  };
}

/** Tickets move while the user pages: one already listed is not listed twice. */
function append(current: TicketPage, page: TicketPage): TicketPage {
  const known = new Set(current.tickets.map((ticket) => ticket.id));
  return {
    tickets: [...current.tickets, ...page.tickets.filter((ticket) => !known.has(ticket.id))],
    next: page.next,
  };
}
