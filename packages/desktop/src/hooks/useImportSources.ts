import { useCallback, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import {
  getListProviderConversationsQueryOptions,
  useListImportProviders,
  type ImportConversationSummary,
  type ImportProviderStatus,
  type ListImportConversationsResponse,
} from "@/api/generated";
import { useAgentCatalog } from "@/api/agentRuntime";
import { apiErrorMessage } from "@/lib/api-errors";
import { importKey, type ImportCandidate } from "@/lib/imports/import-candidates";

/** One agent as a source of conversations. Each is read on its own: a slow one holds up no other. */
export interface ImportSource {
  provider: string;
  state: "loading" | "ready" | "unsupported" | "error";
  /** What failed, when the service says it. */
  message: string | null;
  candidates: readonly ImportCandidate[];
}

export interface ImportSources {
  sources: readonly ImportSource[];
  /** Every conversation of the sources read so far. */
  candidates: readonly ImportCandidate[];
  /** The list of agents itself is on its way, or failed. */
  isLoading: boolean;
  error: unknown;
  retry: (provider: string) => void;
  refresh: () => void;
  isRefreshing: boolean;
}

type ListQuery = UseQueryResult<ListImportConversationsResponse, unknown>;

/** What cannot be used closes the list, what can be fixed comes before it. */
const SUPPORT_ORDER = { supported: 0, error: 1, unsupported: 2 } as const;
const NO_PROVIDERS: readonly ImportProviderStatus[] = [];

/** The conversations of a project that each agent kept on this machine. */
export function useImportSources(projectId: number, enabled = true): ImportSources {
  // Names and logos of the plugins' agents come from the catalog.
  useAgentCatalog({ enabled });
  const listed = useListImportProviders({ query: { enabled } });
  const providers = useMemo(
    () =>
      [...(listed.data?.providers ?? NO_PROVIDERS)].sort(
        (a, b) => SUPPORT_ORDER[a.support] - SUPPORT_ORDER[b.support],
      ),
    [listed.data],
  );
  const supported = useMemo(
    () => providers.filter(({ support }) => support === "supported"),
    [providers],
  );
  const lists = useQueries({
    queries: supported.map(({ provider }) => ({
      ...getListProviderConversationsQueryOptions(projectId, provider),
      enabled,
    })),
    combine: combineLists,
  });

  const { refetch: refetchProviders, isFetching: isCheckingSupport } = listed;
  const sources = useMemo(
    () =>
      providers.map((status) => {
        const list = lists[supported.indexOf(status)];
        return list ? listSource(status.provider, list) : checkedSource(status, isCheckingSupport);
      }),
    [providers, supported, lists, isCheckingSupport],
  );
  const candidates = useMemo(() => sources.flatMap((source) => source.candidates), [sources]);

  const retry = useCallback(
    (provider: string): void => {
      const list = lists[supported.findIndex((status) => status.provider === provider)];
      void (list ?? { refetch: refetchProviders }).refetch();
    },
    [lists, supported, refetchProviders],
  );
  const refresh = useCallback((): void => {
    void refetchProviders();
    for (const list of lists) void list.refetch();
  }, [lists, refetchProviders]);

  const { isLoading, error } = listed;
  const isRefreshing = isCheckingSupport || lists.some((list) => list.isFetching);
  return useMemo(
    () => ({ sources, candidates, isLoading, error, retry, refresh, isRefreshing }),
    [sources, candidates, isLoading, error, retry, refresh, isRefreshing],
  );
}

interface ListState {
  conversations: readonly ImportConversationSummary[] | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

/** Only what the sources read, so that a list's other changes render nothing. */
function combineLists(queries: ListQuery[]): ListState[] {
  return queries.map(({ data, error, isFetching, refetch }) => ({
    conversations: data?.conversations,
    error,
    isFetching,
    refetch,
  }));
}

function listSource(
  provider: string,
  { conversations, error, isFetching }: ListState,
): ImportSource {
  // Tried again, it is loading: the retry shows at once.
  if (error && !isFetching) {
    return {
      provider,
      state: "error",
      message: apiErrorMessage(error, "") || null,
      candidates: [],
    };
  }
  return {
    provider,
    state: conversations ? "ready" : "loading",
    message: null,
    candidates: (conversations ?? []).map((conversation) => ({
      key: importKey(provider, conversation.source_session_id),
      provider,
      conversation,
    })),
  };
}

/** An agent without a list to read: no import, or a check that failed and may be under way again. */
function checkedSource(
  { provider, support, message }: ImportProviderStatus,
  isChecking: boolean,
): ImportSource {
  const state = support === "unsupported" ? "unsupported" : isChecking ? "loading" : "error";
  return { provider, state, message: message ?? null, candidates: [] };
}
