import { INDICATOR_ICONS } from "@cadencr/tab-sdk/protocol";
import { notifyManager, QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  getPluginIndicatorsQueryKey,
  PluginIndicatorIcon,
  type PluginIndicator,
  type PluginIndicatorList,
} from "@/api/generated";
import { act, createTestQueryClient, renderHook } from "@/test-utils";
import { seedQuery, startPendingQuery } from "@/test-fixtures/render-with-queries";

import { indicatorsLabel } from "./indicator-view";
import { rereadPluginIndicators } from "./indicator-list";
import { applyPluginIndicatorsEvent, useFeatureIndicators } from "./indicators";

const KEY = getPluginIndicatorsQueryKey();
const deploy = (feature_id: number, text: string) => ({
  feature_id,
  plugin_id: "deploy",
  indicators: [
    { icon: "rocket" as const, text, tone: "success" as const, tooltip: null },
    { icon: "clock" as const, text: "1", tone: "neutral" as const, tooltip: null },
  ],
  updated_at: "2026-12-25T10:00:00Z",
});
const LIST: PluginIndicatorList = {
  plugins: [
    { plugin_id: "deploy", name: "Deployments" },
    { plugin_id: "alerts", name: "Alerts" },
  ],
  shown: [deploy(1, "v1"), deploy(2, "v2")],
};

function setup() {
  const client = createTestQueryClient();
  seedQuery(client, KEY, LIST);
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const renders = { 1: 0, 2: 0 };
  const follow = (featureId: 1 | 2, enabled = true) =>
    renderHook(
      () => {
        renders[featureId] += 1;
        return useFeatureIndicators(featureId, enabled);
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    ).result;
  const apply = (payload: Record<string, unknown>) =>
    act(async () => {
      applyPluginIndicatorsEvent(client, payload);
      // Observers hear of it once React Query flushes its notifications.
      await new Promise<void>((done) => notifyManager.schedule(done));
    });
  return { client, invalidate, renders, follow, apply };
}

describe("a conversation's plugin indicators", () => {
  it("follow the service's events, without rendering the other rows", async () => {
    const { apply, follow, invalidate, renders } = setup();
    const row = follow(1);
    follow(2);
    expect(row.current).toMatchObject([
      {
        pluginId: "deploy",
        name: "Deployments",
        first: { icon: "rocket", text: "v1", tone: "success" },
        all: [{ text: "v1" }, { icon: "clock" }],
      },
    ]);
    const others = renders[2];

    await apply({ feature_id: 1, plugin_id: "deploy", shown: deploy(1, "v3") });
    expect(row.current).toMatchObject([{ first: { text: "v3" } }]);
    const alert = { ...deploy(1, "!"), plugin_id: "alerts" };
    await apply({ feature_id: 1, plugin_id: "alerts", shown: alert });
    // By plugin, whichever spoke last.
    expect(row.current.map(({ pluginId }) => pluginId)).toEqual(["alerts", "deploy"]);
    await apply({ feature_id: 1, plugin_id: "deploy", shown: null });
    expect(row.current.map(({ pluginId }) => pluginId)).toEqual(["alerts"]);

    expect(renders[2]).toBe(others);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("are none while the option hides them", () => {
    expect(setup().follow(1, false).current).toEqual([]);
  });

  it.each([
    ["an event that names nothing (some were missed)", {}],
    [
      "a plugin the list does not name yet",
      {
        feature_id: 1,
        plugin_id: "new",
        shown: { ...deploy(1, "1"), plugin_id: "new" },
      },
    ],
    [
      "an icon a newer service added",
      {
        feature_id: 1,
        plugin_id: "deploy",
        shown: { ...deploy(1, "1"), indicators: [{ icon: "hologram" }] },
      },
    ],
  ])("are read again after %s", async (_name, payload) => {
    const { apply, client, invalidate } = setup();
    await apply(payload);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY });
    expect(client.getQueryData(KEY)).toBe(LIST);
  });

  describe("while the list is being read", () => {
    const at = (list: PluginIndicatorList, feature_id: number) =>
      list.shown.find((tab) => tab.feature_id === feature_id)?.indicators[0]?.text;

    function reading(before?: PluginIndicatorList) {
      const client = createTestQueryClient();
      client.setQueryDefaults(KEY, { gcTime: Infinity });
      if (before) seedQuery(client, KEY, before);
      const invalidate = vi.spyOn(client, "invalidateQueries");
      const answer = startPendingQuery<PluginIndicatorList>(client, KEY);
      expect(client.getQueryState(KEY)?.fetchStatus).toBe("fetching");
      const hear = (feature_id: number, text: string | null) =>
        applyPluginIndicatorsEvent(client, {
          feature_id,
          plugin_id: "deploy",
          shown: text === null ? null : deploy(feature_id, text),
        });
      return { client, invalidate, answer, hear };
    }

    it.each([
      ["the first time", undefined],
      ["again", LIST],
    ])(
      "%s, events go over the answer in their order, without restarting it",
      async (_n, before) => {
        const { client, invalidate, answer, hear } = reading(before);
        hear(1, "v3");
        hear(2, null);
        hear(1, "v4");
        // Written before these events: it still says v1 and v2.
        await answer(LIST);
        const read = client.getQueryData<PluginIndicatorList>(KEY)!;
        expect(at(read, 1)).toBe("v4");
        expect(at(read, 2)).toBeUndefined();
        expect(invalidate).not.toHaveBeenCalled();

        hear(1, "v5");
        expect(at(client.getQueryData(KEY)!, 1)).toBe("v5");
      },
    );

    it("an event about a plugin the answer does not name reads it again", async () => {
      const { client, invalidate, answer, hear } = reading();
      hear(1, "v3");
      const unnamed = { plugins: [], shown: [] };
      await answer(unnamed);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY });
      expect(client.getQueryData(KEY)).toBe(unnamed);
    });

    it.each([
      ["the socket came back", rereadPluginIndicators],
      [
        "an event that names nothing",
        (client: QueryClient) => applyPluginIndicatorsEvent(client, {}),
      ],
    ])("%s: it is read once more, and nothing older goes over that", async (_n, missed) => {
      const { client, invalidate, answer, hear } = reading(LIST);
      hear(1, "v3");
      missed(client);
      hear(2, "v4");
      // Even the first answer may be the one that missed something.
      expect(invalidate).not.toHaveBeenCalled();
      await answer(LIST);
      expect(invalidate).toHaveBeenCalledOnce();

      const latest = { ...LIST, shown: [deploy(1, "v5"), deploy(2, "v5")] };
      client.setQueryData(KEY, latest);
      await new Promise<void>((done) => notifyManager.schedule(done));
      expect(client.getQueryData(KEY)).toEqual(latest);
    });

    it("a list that cannot be read is asked for once, whatever was heard", async () => {
      const client = createTestQueryClient();
      client.setQueryDefaults(KEY, { gcTime: Infinity });
      const invalidate = vi.spyOn(client, "invalidateQueries");
      const { promise, reject } = Promise.withResolvers<PluginIndicatorList>();
      const read = client.fetchQuery({ queryKey: KEY, queryFn: () => promise, retry: false });
      for (const text of ["v3", "v4", "v5"])
        applyPluginIndicatorsEvent(client, {
          feature_id: 1,
          plugin_id: "deploy",
          shown: deploy(1, text),
        });
      reject(new Error("offline"));
      await expect(read).rejects.toThrow("offline");
      expect(invalidate).toHaveBeenCalledOnce();
    });
  });

  it("never pass an out-of-date list off as current", async () => {
    const { apply, client } = setup();
    await client.invalidateQueries({ queryKey: KEY });
    await apply({ feature_id: 1, plugin_id: "deploy", shown: null });
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
  });
});

describe("what a plugin's indicators say", () => {
  const t = ((_key: string, text: string) => text) as Parameters<typeof indicatorsLabel>[1];
  const said = (...all: [PluginIndicator, ...PluginIndicator[]]) =>
    indicatorsLabel(
      {
        pluginId: "deploy",
        name: "Deployments",
        first: all[0],
        all,
        updatedAt: new Date().toISOString(),
      },
      t,
    );

  it("is its sentence, else its text and what its color means, and its age", () => {
    const failed = { icon: "rocket", text: "v42", tone: "error" } as const;
    expect(said({ ...failed, tooltip: "The deploy failed." })).toBe(
      "Deployments: The deploy failed. · just now",
    );
    expect(said(failed)).toBe("Deployments: v42 · Error · just now");
    expect(said({ icon: "rocket" })).toBe("Deployments · just now");
  });

  it("is one line per indicator when there are several", () => {
    expect(
      said(
        { icon: "x", text: "2", tone: "error", tooltip: "2 jobs failed" },
        { icon: "clock" },
        { icon: "check", text: "14", tone: "success" },
      ),
    ).toBe("Deployments · just now\n2 jobs failed\n14 · Success");
  });
});

describe("the icons a plugin can name", () => {
  it("are the same for the kit and the service", () => {
    expect([...INDICATOR_ICONS].toSorted()).toEqual(Object.values(PluginIndicatorIcon).toSorted());
  });
});
