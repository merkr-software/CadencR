// @vitest-environment happy-dom
import { AxiosError } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createTestQueryClient } from "@/test-fixtures/query-client";
import type { AttentionState } from "@/lib/sidebar-attention";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: request,
}));

import { useFeatureRowSummary } from "./useFeatureRowSummary";

const LOST = new AxiosError("Network Error", "ERR_NETWORK");
const answer = (done: number) => ({ preview: "Done.", todos: { done, total: 7 } });

function readSummary(featureId: number) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ state }: { state: AttentionState }) => useFeatureRowSummary(featureId, state, true),
    { wrapper, initialProps: { state: "working" as AttentionState } },
  );
}

const elapse = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useFeatureRowSummary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    request.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the last todo count through a lost connection, and catches up after it", async () => {
    request.mockResolvedValueOnce(answer(3));
    const { result } = readSummary(1);
    await elapse(0);
    expect(result.current?.todos?.done).toBe(3);

    request.mockRejectedValue(LOST);
    await elapse(60_000);
    expect(request.mock.calls.length).toBeGreaterThan(2);
    expect(result.current).toEqual({ ...answer(3), error: null });

    request.mockResolvedValue(answer(4));
    await elapse(11_000);
    expect(result.current?.todos?.done).toBe(4);
  });

  it("keeps what it showed and asks for nothing while its view is off screen", async () => {
    request.mockResolvedValue(answer(3));
    const client = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(
      ({ onScreen }) => useFeatureRowSummary(5, "working", true, onScreen),
      { wrapper, initialProps: { onScreen: true } },
    );
    await elapse(0);
    const asked = request.mock.calls.length;
    rerender({ onScreen: false });
    await elapse(60_000);
    expect(request).toHaveBeenCalledTimes(asked);
    expect(result.current?.todos?.done).toBe(3);
  });

  it("still loads, rather than fails, when it never got an answer", async () => {
    request.mockRejectedValue(LOST);
    const { result } = readSummary(2);
    await elapse(30_000);
    expect(result.current).toBeUndefined();
  });

  it("asks again when the turn ends, its open details included", async () => {
    request.mockResolvedValue(answer(3));
    const { rerender } = readSummary(4);
    await elapse(0);
    const invalidated = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    rerender({ state: "unread" });
    expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ["/api/features/4/row-summary"],
      ["/api/features/4/row-details"],
    ]);
    invalidated.mockRestore();
  });

  it("reports what the service answers", async () => {
    request.mockRejectedValue(new Error("database is locked"));
    const { result } = readSummary(3);
    await elapse(0);
    expect(result.current?.error).toBe("database is locked");
  });
});
