import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { server } from "@/test/msw-server";
import { createTestQueryClient } from "@/test-utils";
import { useFeatureResources } from "./useFeatureResources";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("measures every 2 s while a view shows it, and stops with the view", async () => {
  const measured = vi.fn();
  server.use(
    http.get("*/api/features/resources", () => {
      measured();
      return HttpResponse.json([]);
    }),
  );
  const client = createTestQueryClient();
  const { unmount } = renderHook(useFeatureResources, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(measured).toHaveBeenCalledTimes(3);

  unmount();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(measured).toHaveBeenCalledTimes(3);
});
