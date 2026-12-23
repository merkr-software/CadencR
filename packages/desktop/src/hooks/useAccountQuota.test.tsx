import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw-server";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient, renderHook, waitFor } from "@/test-utils";
import { useAccountQuota } from "./useAccountQuota";

const START = new Date("2027-03-01T12:00:00Z");
const RESET = START.getTime() / 1000 + 30;

const quota = (used: number, resets_at: number) => ({
  provider: "one",
  read_at: Math.floor(Date.now() / 1000),
  snapshot: { windows: [{ id: "w", duration_minutes: 300, used_percent: used, resets_at }] },
});

function renderQuota() {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAccountQuota("one", undefined, true), { wrapper });
}

describe("useAccountQuota", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(START);
  });
  afterEach(() => vi.useRealTimers());

  it("reads again right after a reset, however often the countdown renders", async () => {
    let reads = 0;
    server.use(
      http.get("*/api/quotas", () => {
        reads += 1;
        return HttpResponse.json(reads === 1 ? quota(97, RESET) : quota(0, RESET + 18_000));
      }),
    );
    const { result } = renderQuota();
    await waitFor(() => expect(result.current.quota).not.toBeNull());
    for (let second = 0; second < 40; second += 1) {
      await act(() => vi.advanceTimersByTimeAsync(1_000));
    }
    await waitFor(() => expect(reads).toBe(2));
    expect(result.current.quota?.snapshot?.windows[0]?.used_percent).toBe(0);
  });

  it("forgets a failed refresh once a later read succeeds", async () => {
    server.use(
      http.get("*/api/quotas", () => HttpResponse.json(quota(10, RESET))),
      http.post("*/api/quotas/refresh", () =>
        HttpResponse.json({ error: "down" }, { status: 503 }),
      ),
    );
    const { result } = renderQuota();
    await waitFor(() => expect(result.current.quota).not.toBeNull());
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    await waitFor(() => expect(result.current.error).toBeNull());
  });
});
