import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FeatureResources } from "@/api/generated";
import { server } from "@/test/msw-server";
import { createTestQueryClient } from "@/test-utils";
import { homePace, useFeatureResources } from "./useFeatureResources";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function measure(
  resources: FeatureResources[],
  options?: Parameters<typeof useFeatureResources>[0],
) {
  const measured = vi.fn();
  server.use(
    http.get("*/api/features/resources", () => {
      measured();
      return HttpResponse.json(resources);
    }),
  );
  const client = createTestQueryClient();
  const { unmount } = renderHook(() => useFeatureResources(options), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { measured, unmount };
}

const elapse = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const RUNNING: FeatureResources[] = [
  { feature_id: 7, project_id: 2, project_name: "shop", title: "Retry", processes: [] },
];

it("measures every 2 s while a view shows it, and stops with the view", async () => {
  const { measured, unmount } = measure([]);
  await elapse(5_000);
  expect(measured).toHaveBeenCalledTimes(3);

  unmount();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(measured).toHaveBeenCalledTimes(3);
});

it.each([
  ["at work", "working", RUNNING, 13],
  ["at rest", "idle", RUNNING, 5],
  ["at rest without a process", "idle", [], 2],
] as const)("follows an agent %s from further away", async (_name, state, resources, times) => {
  const { measured } = measure([...resources], { pace: homePace(state) });
  await elapse(61_000);
  expect(measured).toHaveBeenCalledTimes(times);
});
