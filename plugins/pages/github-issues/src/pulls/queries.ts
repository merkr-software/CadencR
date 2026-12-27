import { useMemo } from "react";
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQueries,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  pluginPagePull,
  pluginPagePullDiscussion,
  pluginPagePullFile,
  pluginPagePullFiles,
  pluginPagePullFindings,
  pluginPagePullMergeStatus,
  pluginPagePulls,
  PluginPagePullsState,
  type PluginPull,
  type PluginPullDetail,
  type PluginPullDiscussion,
  type PluginPullFile,
  type PrMergeStatus,
  type PullFinding,
} from "@cadencr/tab-sdk/api";

import { answered, asPageError, type PageError } from "@/lib/errors";
import { placeOf, type Repository } from "@/lib/repositories";

/** A pull request and where it is. */
export interface ListedPull {
  repository: Repository;
  pull: PluginPull;
}

export interface PullRef {
  repository: Repository;
  number: number;
}

export const pullKey = ({ repository, number }: PullRef, ...rest: unknown[]): unknown[] => [
  "pull",
  repository.url,
  number,
  ...rest,
];

export type PullState = PluginPagePullsState;

export interface PullList {
  items: ListedPull[];
  loading: boolean;
  refreshing: boolean;
  error: PageError | null;
  /** Repositories that could not be read, when others could. */
  missing: { repository: Repository; error: PageError }[];
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  refresh: () => void;
}

/** What involves the user, in every repository. The sidebar counts from it. */
export function useInbox(repositories: Repository[]): PullList {
  const results = useQueries({
    queries: repositories.map((repository) => ({
      queryKey: ["pulls", repository.url, "inbox"],
      queryFn: () => answered(pluginPagePulls({ ...placeOf(repository), inbox: true })),
      refetchInterval: 5 * 60_000,
    })),
  });
  const pages = results.map((result) => result.data);
  const items = useMemo(
    () =>
      pages
        .flatMap((page, index) => {
          const repository = repositories[index];
          return page && repository ? page.pulls.map((pull) => ({ repository, pull })) : [];
        })
        .sort((a, b) => b.pull.updated_at.localeCompare(a.pull.updated_at)),
    // The answers themselves, not the array made on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repositories, ...pages],
  );
  const missing = results.flatMap((result, index) => {
    const repository = repositories[index];
    return result.error && repository ? [{ repository, error: asPageError(result.error) }] : [];
  });
  const answeredOnce = results.some((result) => result.data !== undefined);
  return {
    items,
    loading: results.some((result) => result.isPending) && items.length === 0,
    refreshing: results.some((result) => result.isFetching),
    error: answeredOnce ? null : (missing[0]?.error ?? null),
    missing: answeredOnce ? missing : [],
    hasMore: false,
    loadingMore: false,
    loadMore: () => undefined,
    refresh: () => results.forEach((result) => void result.refetch()),
  };
}

export function usePulls(
  repository: Repository | null,
  state: PullState,
  search: string,
): PullList {
  const query = useInfiniteQuery({
    queryKey: ["pulls", repository?.url, state, search],
    enabled: repository !== null,
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      if (!repository) throw new Error("no repository");
      return answered(
        pluginPagePulls({
          ...placeOf(repository),
          state,
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }),
      );
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const { data } = query;
  const items = useMemo(() => {
    if (!repository) return [];
    // One may move to another page while the user reads.
    // The first page says more of those that involve the user: it wins.
    const byNumber = new Map<number, PluginPull>();
    for (const pull of data?.pages.flatMap((page) => page.pulls) ?? [])
      if (!byNumber.has(pull.number)) byNumber.set(pull.number, pull);
    return [...byNumber.values()].map((pull) => ({ repository, pull }));
  }, [data, repository]);
  return {
    items,
    loading: query.isLoading,
    refreshing: query.isFetching && !query.isFetchingNextPage,
    error: query.error ? asPageError(query.error) : null,
    missing: [],
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
    refresh: () => void query.refetch(),
  };
}

const detailOf = (ref: PullRef) => ({
  queryKey: pullKey(ref, "detail"),
  queryFn: () => answered(pluginPagePull(ref.number, placeOf(ref.repository))),
});

/** Read again each minute on screen, so new commits and checks show by themselves. */
export function usePull(ref: PullRef): UseQueryResult<PluginPullDetail> {
  return useQuery({ ...detailOf(ref), refetchInterval: 60_000 });
}

export const readPull = (client: QueryClient, ref: PullRef): Promise<PluginPullDetail> =>
  client.fetchQuery(detailOf(ref));

export function useDiscussion(ref: PullRef): UseQueryResult<PluginPullDiscussion> {
  return useQuery({
    queryKey: pullKey(ref, "discussion"),
    queryFn: () => answered(pluginPagePullDiscussion(ref.number, placeOf(ref.repository))),
    refetchInterval: 2 * 60_000,
  });
}

export function useMergeStatus(ref: PullRef, open: boolean): UseQueryResult<PrMergeStatus> {
  return useQuery({
    queryKey: pullKey(ref, "merge"),
    enabled: open,
    queryFn: () => answered(pluginPagePullMergeStatus(ref.number, placeOf(ref.repository))),
    // GitHub works out whether it can be merged only once asked.
    refetchInterval: ({ state }) => (state.data?.readiness === "checking" ? 4_000 : 60_000),
  });
}

export function useFindings(ref: PullRef, working: boolean): UseQueryResult<PullFinding[]> {
  return useQuery({
    queryKey: pullKey(ref, "findings"),
    queryFn: () => answered(pluginPagePullFindings(ref.number, { repository: ref.repository.url })),
    refetchInterval: working ? 5_000 : false,
  });
}

export interface PullFilesRead {
  files: PluginPullFile[];
  loading: boolean;
  error: PageError | null;
  retry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
}

/**
 * The files at `head`: every change, or only what came after `since`. A commit
 * never changes, so a refresh leaves what was read. Fails as `new-commits` when the
 * pull request has another head by now.
 */
export function useFiles(ref: PullRef, head: string, since: string | null): PullFilesRead {
  const query = useInfiniteQuery({
    queryKey: pullKey(ref, "files", head, since),
    staleTime: "static",
    initialPageParam: 1,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) =>
      answered(
        pluginPagePullFiles(ref.number, {
          ...placeOf(ref.repository),
          page: pageParam,
          head,
          ...(since ? { since } : {}),
        }),
      ),
    getNextPageParam: (page) => page.next_page ?? undefined,
  });
  const { data } = query;
  const files = useMemo(() => {
    const byPath = new Map(
      data?.pages.flatMap((page) => page.files).map((file) => [file.path, file]),
    );
    return [...byPath.values()];
  }, [data]);
  return {
    files,
    loading: query.isPending || query.isPlaceholderData,
    error: query.error ? asPageError(query.error) : null,
    retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
  };
}

/** A file's lines at a commit. `null`: not text, or too long. */
export const fileTextOf = (ref: PullRef, path: string, sha: string) =>
  queryOptions({
    queryKey: pullKey(ref, "file", sha, path),
    staleTime: "static",
    queryFn: async () => {
      const { text } = await answered(
        pluginPagePullFile(ref.number, { ...placeOf(ref.repository), path, sha }),
      );
      return text ?? null;
    },
  });

/** After a write: what GitHub now says, before the page goes on. */
export async function readAgain(client: QueryClient, ref: PullRef): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: pullKey(ref, "detail") }),
    client.invalidateQueries({ queryKey: pullKey(ref, "discussion") }),
    client.invalidateQueries({ queryKey: pullKey(ref, "merge") }),
  ]);
  void client.invalidateQueries({ queryKey: ["pulls", ref.repository.url] });
}
