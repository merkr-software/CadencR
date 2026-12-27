import { useMemo } from "react";
import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  pluginPageIssue,
  pluginPageIssueComments,
  pluginPageIssues,
  type PluginComments,
  type PluginIssue,
  type PluginIssueDetail,
  type PluginPageIssuesState,
} from "@cadencr/tab-sdk/api";

import { answered, asPageError, type PageError } from "@/lib/errors";
import { placeOf, type Repository } from "@/lib/repositories";

export interface ListedIssue {
  repository: Repository;
  issue: PluginIssue;
}

export interface IssueRef {
  repository: Repository;
  number: number;
}

export interface IssueQuery {
  state: PluginPageIssuesState;
  search: string;
  mine: boolean;
}

export interface IssueList {
  items: ListedIssue[];
  loading: boolean;
  refreshing: boolean;
  error: PageError | null;
  missing: { repository: Repository; error: PageError }[];
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  refresh: () => void;
}

const issueKey = ({ repository, number }: IssueRef, ...rest: unknown[]): unknown[] => [
  "issue",
  repository.url,
  number,
  ...rest,
];

const ask = (
  repository: Repository,
  { state, search, mine }: IssueQuery,
  cursor?: string,
): ReturnType<typeof pluginPageIssues> =>
  answered(
    pluginPageIssues({
      ...placeOf(repository),
      state,
      ...(search ? { search } : {}),
      ...(mine ? { assigned_to_me: true } : {}),
      ...(cursor ? { cursor } : {}),
    }),
  );

/** The latest issues of every repository, together. */
export function useAllIssues(repositories: Repository[], query: IssueQuery): IssueList {
  const results = useQueries({
    queries: repositories.map((repository) => ({
      queryKey: ["issues", repository.url, "latest", query],
      queryFn: () => ask(repository, query),
    })),
  });
  const pages = results.map((result) => result.data);
  const items = useMemo(
    () =>
      pages
        .flatMap((page, index) => {
          const repository = repositories[index];
          return page && repository ? page.issues.map((issue) => ({ repository, issue })) : [];
        })
        .sort((a, b) => b.issue.updated_at.localeCompare(a.issue.updated_at)),
    // The answers themselves, not the array made on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repositories, ...pages],
  );
  const missing = results.flatMap((result, index) => {
    const repository = repositories[index];
    return result.error && repository ? [{ repository, error: asPageError(result.error) }] : [];
  });
  const some = results.some((result) => result.data !== undefined);
  return {
    items,
    loading: results.some((result) => result.isPending) && items.length === 0,
    refreshing: results.some((result) => result.isFetching),
    error: some ? null : (missing[0]?.error ?? null),
    missing: some ? missing : [],
    hasMore: false,
    loadingMore: false,
    loadMore: () => undefined,
    refresh: () => results.forEach((result) => void result.refetch()),
  };
}

export function useIssues(repository: Repository | null, query: IssueQuery): IssueList {
  const read = useInfiniteQuery({
    queryKey: ["issues", repository?.url, query],
    enabled: repository !== null,
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      if (!repository) throw new Error("no repository");
      return ask(repository, query, pageParam || undefined);
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const { data } = read;
  const items = useMemo(() => {
    if (!repository) return [];
    // One may move to another page while the user reads.
    const byNumber = new Map(
      data?.pages.flatMap((page) => page.issues).map((issue) => [issue.number, issue]),
    );
    return [...byNumber.values()].map((issue) => ({ repository, issue }));
  }, [data, repository]);
  return {
    items,
    loading: read.isLoading,
    refreshing: read.isFetching && !read.isFetchingNextPage,
    error: read.error ? asPageError(read.error) : null,
    missing: [],
    hasMore: read.hasNextPage,
    loadingMore: read.isFetchingNextPage,
    loadMore: () => void read.fetchNextPage(),
    refresh: () => void read.refetch(),
  };
}

const detailOf = (ref: IssueRef) => ({
  queryKey: issueKey(ref, "detail"),
  queryFn: () => answered(pluginPageIssue(ref.number, placeOf(ref.repository))),
});

export function useIssue(ref: IssueRef): UseQueryResult<PluginIssueDetail> {
  return useQuery(detailOf(ref));
}

export const readIssue = (client: QueryClient, ref: IssueRef): Promise<PluginIssueDetail> =>
  client.fetchQuery(detailOf(ref));

export function useIssueComments(ref: IssueRef): UseQueryResult<PluginComments> {
  return useQuery({
    queryKey: issueKey(ref, "comments"),
    queryFn: () => answered(pluginPageIssueComments(ref.number, placeOf(ref.repository))),
    refetchInterval: 2 * 60_000,
  });
}

/** After a write: what GitHub now says, before the page goes on. */
export async function readIssueAgain(client: QueryClient, ref: IssueRef): Promise<void> {
  await client.invalidateQueries({ queryKey: issueKey(ref) });
  void client.invalidateQueries({ queryKey: ["issues", ref.repository.url] });
}
