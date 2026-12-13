import { QueryClient } from "@tanstack/react-query";

/**
 * Creates a fresh QueryClient suitable for tests (no retries, no cache time).
 */
export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
        staleTime: 0,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

type QueryPredicate = (query: { queryKey: readonly unknown[] }) => boolean;

export function getInvalidatePredicate(options: unknown): QueryPredicate {
  if (typeof options !== "object" || options === null || !("predicate" in options)) {
    throw new Error("Expected invalidateQueries to receive a predicate");
  }
  const predicate = options.predicate;
  if (typeof predicate !== "function") {
    throw new Error("Expected invalidateQueries predicate to be a function");
  }
  return predicate as QueryPredicate;
}
