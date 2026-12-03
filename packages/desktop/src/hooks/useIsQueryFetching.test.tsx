import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createTestQueryClient } from "@/test-utils";
import { useIsQueryFetching } from "./useIsQueryFetching";

const KEY: QueryKey = ["/api/git/status", { feature_id: 42 }];

function mount(queryClient: QueryClient, enabled = true, onRender = () => {}) {
  const read = ({ on, key }: { on: boolean; key: QueryKey }): boolean => {
    onRender();
    return useIsQueryFetching(key, on);
  };
  return renderHook(read, {
    initialProps: { on: enabled, key: KEY },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

/** Starts a fetch and returns what settles it. */
function startFetch(queryClient: QueryClient, queryKey = KEY) {
  const answer = Promise.withResolvers<string>();
  const done = queryClient
    .fetchQuery({ queryKey, gcTime: 60_000, queryFn: () => answer.promise })
    .catch(() => {});
  return async (outcome: "success" | "error" = "success"): Promise<void> => {
    if (outcome === "success") answer.resolve("ok");
    else answer.reject(new Error("unreachable"));
    await done;
  };
}

describe("useIsQueryFetching", () => {
  it.each(["success", "error"] as const)("follows a fetch up to its %s", async (outcome) => {
    const queryClient = createTestQueryClient();
    const { result } = mount(queryClient);
    expect(result.current).toBe(false);

    const finish = startFetch(queryClient);
    await waitFor(() => expect(result.current).toBe(true));
    await act(() => finish(outcome));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("sees a fetch already running when it mounts", () => {
    const queryClient = createTestQueryClient();
    startFetch(queryClient);
    expect(mount(queryClient).result.current).toBe(true);
  });

  it("matches the key whatever the order of its parameters", async () => {
    const queryClient = createTestQueryClient();
    const { result, rerender } = mount(queryClient);
    rerender({ on: true, key: ["/api/x", { a: 1, b: 2 }] });
    startFetch(queryClient, ["/api/x", { b: 2, a: 1 }]);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("drops a fetch whose query is removed", async () => {
    const queryClient = createTestQueryClient();
    startFetch(queryClient);
    const { result } = mount(queryClient);
    act(() => queryClient.removeQueries({ queryKey: KEY, exact: true }));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("ignores other queries without rendering or walking the cache", async () => {
    const queryClient = createTestQueryClient();
    const onRender = vi.fn();
    const { result } = mount(queryClient, true, onRender);
    onRender.mockClear();
    const walk = vi.spyOn(queryClient.getQueryCache(), "getAll");
    await act(async () => {
      startFetch(queryClient, ["/api/git/status", { feature_id: 43 }]);
      for (let i = 0; i < 20; i += 1) queryClient.setQueryData(["unrelated", i], i);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current).toBe(false);
    expect(onRender).not.toHaveBeenCalled();
    expect(walk).not.toHaveBeenCalled();
  });

  it("answers false while disabled and catches up when enabled", () => {
    const queryClient = createTestQueryClient();
    const subscribe = vi.spyOn(queryClient.getQueryCache(), "subscribe");
    startFetch(queryClient);
    const { result, rerender } = mount(queryClient, false);
    expect(result.current).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();
    rerender({ on: true, key: KEY });
    expect(result.current).toBe(true);
    rerender({ on: false, key: KEY });
    expect(result.current).toBe(false);
  });

  it("follows another key when it changes", async () => {
    const queryClient = createTestQueryClient();
    startFetch(queryClient, ["other"]);
    const { result, rerender } = mount(queryClient);
    expect(result.current).toBe(false);
    rerender({ on: true, key: ["other"] });
    expect(result.current).toBe(true);
  });
});
