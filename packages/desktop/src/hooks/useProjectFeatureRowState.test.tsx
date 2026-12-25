import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getGetBranchQueryKey, type GitStatusSnapshot } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { clearGitCheckoutQueries } from "@/stores/git-status-queries";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import {
  handleGitEnvelope,
  resetGitInvalidationSchedulingForTest,
} from "@/stores/ws-git-status-handler";
import { createMockApiFeature, createMockGitStatus } from "@/test-fixtures";
import { act, renderHook, waitFor } from "@/test-utils";
import { useProjectFeatureRowState } from "./useProjectFeatureRowState";

const request = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ featureId: null as number | null }));
vi.mock("@/api/client", () => ({ customInstance: request }));
vi.mock("@/lib/conversation-preload", () => ({ preloadConversation: vi.fn() }));
vi.mock("@/hooks/useRouteFeatureIds", () => ({
  useIsRouteFeature: (featureId: number) => route.featureId === featureId,
}));

const feature = createMockApiFeature({ id: 7, project_id: 2 });
/** What the folder holds: each request reads it when it is made. */
let insertionsOnDisk: number;

/** The row of a conversation the sidebar marks as active, and every figure it showed. */
function renderRow({ hasLiveWorktree = false } = {}) {
  const shown: (number | undefined)[] = [];
  const view = renderHook(
    () => {
      const figure = useProjectFeatureRowState(feature, 2, true, hasLiveWorktree).gitStats
        ?.insertions;
      if (shown.length === 0 || shown.at(-1) !== figure) shown.push(figure);
      return figure;
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  return { ...view, shown };
}

type Row = ReturnType<typeof renderRow>;
const git = () => useGitStatusStore.getState();
const statsRequests = () =>
  request.mock.calls.filter(([config]) => config.url === "/api/git/stats").length;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const shows = (row: Row, figure: number) => waitFor(() => expect(row.result.current).toBe(figure));

/** The workspace comes on screen and asks for its Git status. */
function show(row: Row) {
  route.featureId = 7;
  row.rerender();
  act(() => {
    if (git().hydrationEpoch[7] == null) git().discardSnapshot(7);
    git().setSubscription(7, "pending");
  });
}
/** Another page covers the workspace. */
function hide(row: Row) {
  act(() => {
    git().discardSnapshot(7);
    git().setSubscription(7);
  });
  route.featureId = null;
  row.rerender();
}
const answer = (change: Partial<GitStatusSnapshot> = {}) =>
  act(() => handleGitEnvelope("status", { ...createMockGitStatus({ feature_id: 7, ...change }) }));
const fail = (code?: string) =>
  act(() => handleGitEnvelope("status_error", { feature_id: 7, code, error: "No Git status" }));

beforeEach(() => {
  insertionsOnDisk = 10;
  request.mockImplementation(async () => ({ insertions: insertionsOnDisk, deletions: 0 }));
  queryClient.setQueryData(getGetBranchQueryKey({ project_id: 2 }), {
    has_git: true,
    branch: "main",
  });
});

afterEach(() => {
  route.featureId = null;
  request.mockReset();
  resetGitInvalidationSchedulingForTest();
  queryClient.clear();
  useGitStatusStore.setState(useGitStatusStore.getInitialState(), true);
});

it("asks for an opened conversation's figures once, when its checkout answers", async () => {
  const row = renderRow();
  await settle();
  show(row);
  await settle();
  expect(statsRequests()).toBe(0);

  answer();

  await shows(row, 10);
  expect(statsRequests()).toBe(1);
});

it("follows the changes made while the conversation is open", async () => {
  const row = renderRow();
  show(row);
  answer();
  await shows(row, 10);

  insertionsOnDisk = 15;
  answer({ uncommitted_count: 2, computed_at: 1_700_000_000_001 });

  await shows(row, 15);
});

it("keeps the last figures on screen until a reopened conversation has new ones", async () => {
  const row = renderRow();
  show(row);
  answer();
  await shows(row, 10);
  hide(row);

  insertionsOnDisk = 15;
  show(row);
  await settle();
  answer({ computed_at: 1_700_000_000_001 });

  await shows(row, 15);
  expect(row.shown).toEqual([undefined, 10, 15]);
  expect(statsRequests()).toBe(2);
});

it("never shows the figures of a worktree that is gone, even once it is back", async () => {
  const row = renderRow();
  show(row);
  answer();
  await shows(row, 10);

  fail("WORKTREE_UNAVAILABLE");
  await settle();
  expect(row.result.current).toBeUndefined();
  expect(statsRequests()).toBe(1);

  insertionsOnDisk = 15;
  answer({ computed_at: 1_700_000_000_001 });
  await shows(row, 15);
  expect(row.shown).toEqual([undefined, 10, undefined, 15]);
});

it("drops the figures of a worktree that went away while another page was shown", async () => {
  const row = renderRow();
  show(row);
  answer();
  await shows(row, 10);
  hide(row);

  show(row);
  fail("WORKTREE_UNAVAILABLE");
  await settle();

  expect(row.result.current).toBeUndefined();
  expect(statsRequests()).toBe(1);
});

it("drops the project folder's figures when the conversation gets its worktree", async () => {
  const row = renderRow();
  show(row);
  answer();
  await shows(row, 10);

  insertionsOnDisk = 0;
  act(() => {
    clearGitCheckoutQueries(queryClient, 7);
    git().discardSnapshot(7);
    git().bumpWatcherEpoch(7);
  });
  expect(row.result.current).toBeUndefined();
  answer({ computed_at: 1_700_000_000_001 });

  await shows(row, 0);
  expect(row.shown).toEqual([undefined, 10, undefined, 0]);
});

it("still asks when the status fails for a checkout that exists", async () => {
  const row = renderRow();
  show(row);
  fail();

  await shows(row, 10);
  expect(statsRequests()).toBe(1);

  answer();
  await settle();
  expect(statsRequests()).toBe(2);
});

it("asks for a live worktree's figures when its conversation is not on screen", async () => {
  const row = renderRow({ hasLiveWorktree: true });
  await shows(row, 10);
  expect(statsRequests()).toBe(1);

  show(row);
  answer();
  await waitFor(() => expect(statsRequests()).toBe(2));
  await shows(row, 10);
  expect(row.shown).toEqual([undefined, 10]);
});
