import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "@/test/msw-server";
import { prAutopilot } from "@/test-fixtures/pr-autopilot";
import {
  refreshPrAutopilots,
  selectPrAutopilotOf,
  usePrAutopilotStore,
} from "@/stores/pr-autopilot-store";

const store = usePrAutopilotStore;

beforeEach(() => store.setState(store.getInitialState(), true));

describe("refreshPrAutopilots", () => {
  it("keeps what it knew when a read fails, and says so", async () => {
    server.use(http.get("*/api/pr-autopilots", () => HttpResponse.json([prAutopilot()])));
    await refreshPrAutopilots();
    expect(selectPrAutopilotOf(1, 42)(store.getState())?.state).toBe("watching");
    expect(selectPrAutopilotOf(1, 43)(store.getState())).toBeUndefined();

    server.use(
      http.get("*/api/pr-autopilots", () =>
        HttpResponse.json({ error: "Database is busy", code: "BUSY" }, { status: 503 }),
      ),
    );
    await refreshPrAutopilots();
    expect(store.getState()).toMatchObject({
      error: "Database is busy",
      loaded: true,
      refreshing: false,
    });
    expect(store.getState().byFeature[1]).toBeDefined();
  });

  it("drops an answer a later read overtook", async () => {
    let releaseFirst = (): void => {};
    const held = new Promise<void>((resolve) => (releaseFirst = resolve));
    const answer = vi.fn<() => Promise<Response>>();
    answer
      .mockImplementationOnce(async () => {
        await held;
        return HttpResponse.json([prAutopilot({ state: "fixing" })]);
      })
      .mockImplementation(async () => HttpResponse.json([]));
    server.use(http.get("*/api/pr-autopilots", () => answer()));
    const first = refreshPrAutopilots();
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    await refreshPrAutopilots();
    releaseFirst();
    await first;
    expect(store.getState().byFeature).toEqual({});
  });

  it("takes an answer that comes while a later read is still out", async () => {
    let releaseSecond = (): void => {};
    const held = new Promise<void>((resolve) => (releaseSecond = resolve));
    let asked = 0;
    server.use(
      http.get("*/api/pr-autopilots", async () => {
        asked += 1;
        if (asked === 1) return HttpResponse.json([prAutopilot()]);
        await held;
        return HttpResponse.json([]);
      }),
    );
    const first = refreshPrAutopilots();
    await vi.waitFor(() => expect(asked).toBe(1));
    const second = refreshPrAutopilots();
    await first;
    expect(store.getState()).toMatchObject({ loaded: true, refreshing: true });
    expect(store.getState().byFeature[1]).toBeDefined();
    releaseSecond();
    await second;
    expect(store.getState()).toMatchObject({ byFeature: {}, refreshing: false });
  });

  it("keeps the same list when nothing changed", async () => {
    server.use(http.get("*/api/pr-autopilots", () => HttpResponse.json([prAutopilot()])));
    await refreshPrAutopilots();
    const before = store.getState().byFeature;
    await refreshPrAutopilots();
    expect(store.getState().byFeature).toBe(before);
  });
});
