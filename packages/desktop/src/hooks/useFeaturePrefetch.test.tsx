import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { getGetBranchQueryKey } from "@/api/generated";
import { createTestQueryClient, renderHook } from "@/test-utils";
import { useFeaturePrefetch } from "./useFeaturePrefetch";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ customInstance: request }));
vi.mock("@/lib/conversation-preload", () => ({ preloadConversation: vi.fn() }));

afterEach(() => {
  request.mockReset();
  vi.useRealTimers();
});

it.each(["failed", "plain", "git"])(
  "prefetches stats only on confirmed Git detection (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    const client = createTestQueryClient();
    const key = getGetBranchQueryKey({ project_id: 2 });
    client.setQueryData(key, { has_git: true, branch: "main" }, { updatedAt: 1 });
    if (outcome === "failed") request.mockRejectedValueOnce(new Error("Moved"));
    else
      request.mockResolvedValueOnce({
        has_git: outcome === "git",
        branch: outcome === "git" ? "main" : null,
      });
    request.mockResolvedValue({ insertions: 0, deletions: 0 });
    const { result } = renderHook(() => useFeaturePrefetch(9, 2), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    result.current();
    await vi.advanceTimersByTimeAsync(100);
    const urls = request.mock.calls.map(([config]) => config.url);
    expect(urls).toEqual(
      outcome === "git" ? ["/api/git/branch", "/api/git/stats"] : ["/api/git/branch"],
    );
  },
);
