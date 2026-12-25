import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, renderHook } from "@/test-utils";
import { useFeaturePrefetch } from "./useConversationPreloadIntent";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ customInstance: request }));
vi.mock("@/lib/conversation-preload", () => ({ preloadConversation: vi.fn() }));

afterEach(() => {
  request.mockReset();
  vi.useRealTimers();
});

it("prefetches the project's branch, and leaves the git stats to the opened conversation", async () => {
  vi.useFakeTimers();
  const client = createTestQueryClient();
  request.mockResolvedValue({ has_git: true, branch: "main" });
  const { result } = renderHook(() => useFeaturePrefetch(9, 2), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });

  result.current();
  await vi.advanceTimersByTimeAsync(100);

  expect(request.mock.calls.map(([config]) => config.url)).toEqual(["/api/git/branch"]);
});
