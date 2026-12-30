import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import type { GitStatusSnapshot, PrState, PrStatusSnapshot, PrSummary } from "@/api/generated";
import { createTestQueryClient } from "@/test-fixtures/query-client";
import { __resetStableReadRequestsForTests } from "@/api/stable-read-requests";
import { API_BASE_URL, server } from "@/test/msw-server";
import { usePrStatusStore } from "@/stores/usePrStatusStore";
import { useFollowedProposal } from "./useFollowedProposal";

const asked: string[] = [];

function follow(state: PrState, ahead: number, gained: number | "fails") {
  // A development build answers a repeated read from memory for a moment.
  __resetStableReadRequestsForTests();
  const pr = { number: 12, state, head_sha: "abc" } as PrSummary;
  usePrStatusStore.setState({ byFeature: { 42: { feature_id: 42, pr } as PrStatusSnapshot } });
  server.use(
    http.get(`${API_BASE_URL}/api/git/pr/creation/follow-up`, ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("proposed_sha") ?? "");
      return gained === "fails"
        ? HttpResponse.json({ code: "GIT", error: "bad index" }, { status: 500 })
        : HttpResponse.json({ commit_count: gained });
    }),
  );
  const client = createTestQueryClient();
  const snapshot = { ahead_of_target: ahead, head_sha: "def" } as GitStatusSnapshot;
  const { result } = renderHook(() => useFollowedProposal(42, snapshot), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { result, settled: () => waitFor(() => expect(client.isFetching()).toBe(0)) };
}

describe("useFollowedProposal", () => {
  afterEach(() => {
    asked.length = 0;
    usePrStatusStore.setState(usePrStatusStore.getInitialState());
  });

  it.each([
    ["open", 3, true],
    ["draft", 3, true],
    ["closed", 0, true],
    ["closed", 3, false],
    ["merged", 0, true],
  ] as const)("tells without asking Git for a %s one %i commits ahead", (state, ahead, kept) => {
    const { result } = follow(state, ahead, 1);
    expect(result.current?.number).toBe(kept ? 12 : undefined);
    expect(asked).toEqual([]);
  });

  it("gives way to a new one once the branch gained commits after the merge", async () => {
    const { result } = follow("merged", 3, 1);
    expect(result.current?.number).toBe(12);
    await waitFor(() => expect(result.current).toBeUndefined());
    expect(asked).toEqual(["abc"]);
  });

  it.each([0, "fails"] as const)("stays when Git's answer is %s", async (gained) => {
    const { result, settled } = follow("merged", 3, gained);
    await waitFor(() => expect(asked).toHaveLength(1));
    await settled();
    expect(result.current?.number).toBe(12);
  });
});
