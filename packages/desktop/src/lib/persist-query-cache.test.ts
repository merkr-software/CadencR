// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_DELAY_MS, subscribePersistedQueries } from "./persist-query-cache";

const LONG_ENOUGH = PERSIST_DELAY_MS + 5_000;

function setup() {
  const client = new QueryClient();
  const saved: PersistedClient[] = [];
  const persister: Persister = {
    persistClient: (state) => {
      saved.push(state);
    },
    restoreClient: () => undefined,
    removeClient: () => undefined,
  };
  const stop = subscribePersistedQueries(client, persister);
  return { client, saved, stop };
}

const savedKeys = (state: PersistedClient | undefined): unknown[] =>
  (state?.clientState.queries ?? []).map((query) => query.queryKey[0]);

describe("subscribePersistedQueries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gathers a burst of changes into one save with the last values", async () => {
    const { client, saved } = setup();
    for (let id = 0; id < 50; id += 1) client.setQueryData([`/api/features/${id}`], id);
    client.setQueryData(["/api/features/0"], "renamed");
    client.setQueryData(["/api/git/stats"], { insertions: 1 });
    expect(saved).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(saved).toHaveLength(1);
    expect(savedKeys(saved[0])).toHaveLength(50);
    expect(savedKeys(saved[0])).not.toContain("/api/git/stats");
    expect(saved[0]?.clientState.queries[0]?.state.data).toBe("renamed");
  });

  it("saves again for a later change, and for a removed query", async () => {
    const { client, saved } = setup();
    client.setQueryData(["/api/projects"], ["a"]);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    client.removeQueries({ queryKey: ["/api/projects"] });
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(saved.map(savedKeys)).toEqual([["/api/projects"], []]);
  });

  it("neither walks the cache nor saves for queries it does not keep", async () => {
    const { client, saved } = setup();
    const walk = vi.spyOn(client.getQueryCache(), "getAll");
    for (let id = 0; id < 50; id += 1) client.setQueryData(["/api/git/stats", { id }], id);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(walk).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("drops the pending save when it stops", async () => {
    const { client, saved, stop } = setup();
    client.setQueryData(["/api/projects"], ["a"]);
    stop();
    client.setQueryData(["/api/projects"], ["b"]);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(saved).toHaveLength(0);
  });
});
