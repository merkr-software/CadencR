import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { RemoteFollow } from "@/api/generated";
import { invalidateRemoteFollows, remoteFollowState } from "./remote-follow";

function follow(state: string): RemoteFollow {
  return {
    node_id: "node-b",
    session_uuid: "s-1",
    state,
    pending_gates: [],
    follow_gates: true,
    follow_completion: true,
    updated_at: "2026-12-11T10:00:00Z",
  };
}

function seeded(): QueryClient {
  const client = new QueryClient();
  client.setQueryData(["/api/features/1/remote-follows"], []);
  client.setQueryData(["/api/features/2/remote-follows"], []);
  client.setQueryData(["/api/features/1"], {});
  return client;
}

function invalidated(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.isInvalidated)
    .map((query) => String(query.queryKey[0]))
    .sort();
}

describe("remoteFollowState", () => {
  it("keeps the states it knows and reads an unknown one as running", () => {
    expect(remoteFollowState(follow("waiting"))).toBe("waiting");
    expect(remoteFollowState(follow("gone"))).toBe("gone");
    expect(remoteFollowState(follow("paused"))).toBe("running");
  });
});

describe("invalidateRemoteFollows", () => {
  it("refetches the follows of the conversation the event names", () => {
    const client = seeded();
    invalidateRemoteFollows(client, 2);
    expect(invalidated(client)).toEqual(["/api/features/2/remote-follows"]);
  });

  it("refetches every conversation's follows when the event lost its payload", () => {
    const client = seeded();
    invalidateRemoteFollows(client);
    expect(invalidated(client)).toEqual([
      "/api/features/1/remote-follows",
      "/api/features/2/remote-follows",
    ]);
  });
});
