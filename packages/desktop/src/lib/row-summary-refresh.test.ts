import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { refreshRowSummary, resetRowSummaryRefreshForTest } from "./row-summary-refresh";

describe("refreshRowSummary", () => {
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  const refreshed = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);

  beforeEach(() => {
    vi.useFakeTimers();
    invalidate.mockClear();
    resetRowSummaryRefreshForTest();
  });
  afterEach(() => vi.useRealTimers());

  it("reads at once, then once more for the rest of a burst, whichever features changed", () => {
    refreshRowSummary("a", 1);
    expect(refreshed()).toEqual(["/api/features/1/row-summary"]);

    for (let call = 0; call < 10; call++) refreshRowSummary("a", 1);
    refreshRowSummary("b", 2);
    expect(refreshed()).toHaveLength(1);

    vi.runAllTimers();
    expect(refreshed().slice(1)).toEqual([
      "/api/features/1/row-summary",
      "/api/features/2/row-summary",
    ]);
  });

  it("leaves another machine's row to its own pace", () => {
    refreshRowSummary(remoteSessionId("node", 1), 1);
    refreshRowSummary("a", null);
    vi.runAllTimers();

    expect(refreshed()).toEqual([]);
  });
});
