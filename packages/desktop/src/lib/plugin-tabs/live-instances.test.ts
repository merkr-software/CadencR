import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryObserver } from "@tanstack/react-query";
import { getPluginTabListQueryKey } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";

import { rereadPluginIndicators } from "./indicator-list";
import {
  handlePluginTabChanged,
  registerLivePluginTab,
  reloadLivePluginTab,
  resyncLivePluginTabs,
} from "./live-instances";

vi.mock("./indicator-list", () => ({ rereadPluginIndicators: vi.fn() }));

const cleanups: Array<() => void> = [];

function live(instanceId: string, pluginId: string) {
  const controls = { pluginId, reload: vi.fn(), refresh: vi.fn(), configChanged: vi.fn() };
  cleanups.push(registerLivePluginTab(instanceId, controls));
  return controls;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  // Close the change coalescer's settle window between tests.
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

describe("handlePluginTabChanged", () => {
  it("refetches plugin-tab reads and refreshes only that plugin's live tabs", () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const graph1 = live("1:plugin:graph", "graph");
    const graph2 = live("2:plugin:graph", "graph");
    const other = live("1:plugin:other", "other");

    handlePluginTabChanged({ plugin_id: "graph" });

    expect(invalidate).toHaveBeenCalledOnce();
    expect(rereadPluginIndicators).toHaveBeenCalledWith(queryClient);
    expect(graph1.refresh).toHaveBeenCalledOnce();
    expect(graph2.refresh).toHaveBeenCalledOnce();
    expect(other.refresh).not.toHaveBeenCalled();
  });

  it("tells a page its settings were saved without reloading it", () => {
    vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const page = live("page:tickets", "tickets");
    handlePluginTabChanged({ plugin_id: "tickets", configuration: true });
    expect(page.configChanged).toHaveBeenCalledOnce();
    expect(page.refresh).not.toHaveBeenCalled();
  });

  it("refreshes every live tab for a bare (lagged) event", () => {
    vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const graph = live("1:plugin:graph", "graph");
    const other = live("1:plugin:other", "other");
    handlePluginTabChanged({});
    expect(graph.refresh).toHaveBeenCalledOnce();
    expect(other.refresh).toHaveBeenCalledOnce();
  });

  it("folds a burst of changes into one trailing refetch and reload", () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const graph = live("1:plugin:graph", "graph");
    const other = live("1:plugin:other", "other");
    const unrelated = live("1:plugin:third", "third");

    handlePluginTabChanged({ plugin_id: "graph" });
    handlePluginTabChanged({ plugin_id: "graph" });
    handlePluginTabChanged({ plugin_id: "other" });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(graph.refresh).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(300);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(graph.refresh).toHaveBeenCalledTimes(2);
    expect(other.refresh).toHaveBeenCalledTimes(1);
    expect(unrelated.refresh).not.toHaveBeenCalled();
  });
});

describe("resyncLivePluginTabs", () => {
  /** The plugin list on screen, answered by `builds` each time it is read. */
  async function listed(builds: () => Record<string, string>): Promise<void> {
    const observer = new QueryObserver(queryClient, {
      queryKey: getPluginTabListQueryKey(),
      queryFn: async () => Object.entries(builds()).map(([id, revision]) => ({ id, revision })),
      retry: false,
    });
    cleanups.push(observer.subscribe(() => undefined));
    await observer.refetch();
  }

  it("reloads the pages whose build changed, and has the others read their settings", async () => {
    let tickets = "1";
    await listed(() => ({ tickets, notes: "1" }));
    const changed = live("page:tickets", "tickets");
    const same = live("page:notes", "notes");
    tickets = "2";
    await resyncLivePluginTabs();
    expect(changed.refresh).toHaveBeenCalledOnce();
    expect(changed.configChanged).not.toHaveBeenCalled();
    expect(same.refresh).not.toHaveBeenCalled();
    expect(same.configChanged).toHaveBeenCalledOnce();
    await resyncLivePluginTabs();
    expect(changed.refresh).toHaveBeenCalledOnce();
  });

  it("does not reload again a build an event already reloaded", async () => {
    let tickets = "1";
    await listed(() => ({ tickets }));
    const page = live("page:tickets", "tickets");
    tickets = "2";
    handlePluginTabChanged({ plugin_id: "tickets" });
    await vi.advanceTimersByTimeAsync(300);
    expect(page.refresh).toHaveBeenCalledOnce();
    await resyncLivePluginTabs();
    expect(page.refresh).toHaveBeenCalledOnce();
  });
});

describe("reloadLivePluginTab", () => {
  it("reloads a mounted tab and reports when none is running", () => {
    const graph = live("1:plugin:graph", "graph");
    expect(reloadLivePluginTab("1:plugin:graph")).toBe(true);
    expect(graph.reload).toHaveBeenCalledOnce();
    expect(reloadLivePluginTab("9:plugin:graph")).toBe(false);
  });
});
