import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  handleAppEnvelope,
  lookupFeature,
  lookupListedFeature,
  resetEditorInvalidationSchedulingForTest,
} from "./session-status-handlers";
import { queryClient } from "@/lib/queryClient";
import { getInvalidatePredicate } from "@/test-fixtures/query-client";

function fireFileTreeChanged(): void {
  handleAppEnvelope("editor", "file_tree.changed", {});
}

describe("handleAppEnvelope · editor/file_tree.changed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetEditorInvalidationSchedulingForTest();
  });
  afterEach(() => {
    resetEditorInvalidationSchedulingForTest();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("coalesces a burst of file-tree changes into one leading + one trailing refetch", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    // A build / agent writing files fires a burst faster than the settle window.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(100);
      fireFileTreeChanged();
    }

    // Only the leading edge has fired so far — the rest are coalescing.
    expect(spy).toHaveBeenCalledTimes(1);

    // Let the churn settle → exactly one trailing refetch.
    vi.advanceTimersByTime(1_500);
    expect(spy).toHaveBeenCalledTimes(2);

    // No further churn → window closes, no extra invalidations.
    vi.advanceTimersByTime(5_000);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("refetches editor content and tree data without re-counting the whole tree", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    fireFileTreeChanged();

    const predicate = getInvalidatePredicate(spy.mock.calls[0]?.[0]);
    expect(predicate({ queryKey: ["/api/editor/read", { path: "a.ts" }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/read-image", { path: "a.png" }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree", {}] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree-all", {}] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree-count", {}] })).toBe(false);
    expect(predicate({ queryKey: ["/api/editor/search", { q: "x" }] })).toBe(true);
    // Git content queries must not be swept up here — that was the storm.
    expect(predicate({ queryKey: ["/api/git/diff", { feature_id: 7 }] })).toBe(false);
    expect(predicate({ queryKey: ["/api/git/stats", { feature_id: 7 }] })).toBe(false);
  });

  it("refetches the project list when a theme file changes", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    // A theme's label is the name of its project in the sidebar, and the
    // backend renames the project from this same write.
    handleAppEnvelope("app", "theme_event", { id: "vamp" });

    expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/themes"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/projects"] });
  });

  it("treats a change after the window as a fresh leading edge", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    fireFileTreeChanged(); // leading — fires now
    vi.advanceTimersByTime(1_500); // window closes, no trailing (single event)
    expect(spy).toHaveBeenCalledTimes(1);

    fireFileTreeChanged(); // fresh leading — fires now
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("refetches only the document previews the event names", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const documentKey = (file_path: string) => [
      "/api/editor/read-document",
      { project_id: 1, feature_id: 2, file_path },
    ];

    fireFileTreeChanged();
    const editorWave = getInvalidatePredicate(spy.mock.calls[0]?.[0]);
    expect(editorWave({ queryKey: documentKey("out/report.xlsx") })).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);

    handleAppEnvelope("editor", "file_tree.changed", { documents: ["out/report.xlsx"] });
    const documents = getInvalidatePredicate(spy.mock.calls.at(-1)?.[0]);
    expect(documents({ queryKey: documentKey("out/report.xlsx") })).toBe(true);
    expect(documents({ queryKey: documentKey("deck.pptx") })).toBe(false);
    expect(documents({ queryKey: ["/api/editor/read", { path: "out/report.xlsx" }] })).toBe(false);
  });

  it("refreshes managed inventory without rereading authored themes or project settings", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    handleAppEnvelope("app", "theme_event", { id: "managed:midnight" });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith({ queryKey: ["marketplace", "managed-themes"] });
  });
});

describe("lookupFeature", () => {
  afterEach(() => queryClient.clear());

  it("skips per-feature queries that share the feature lists' key prefix", () => {
    // A pending gate cached (or restored from the persisted cache) under the
    // lists' prefix used to throw here and abort the whole status snapshot.
    queryClient.setQueryData(["/api/features", 7, "pending-gate", "req-1"], {
      request_id: "req-1",
    });
    queryClient.setQueryData(["/api/features", { project_id: 1 }], [{ id: 7, title: "Seven" }]);
    expect(lookupFeature(7)).toMatchObject({ id: 7, title: "Seven" });
    expect(lookupFeature(8)).toBeUndefined();
  });
});

describe("lookupListedFeature", () => {
  afterEach(() => queryClient.clear());

  it("dates a listed record with its list, and zero once the list is invalidated", async () => {
    queryClient.setQueryData(["/api/features", { project_id: 1 }], [{ id: 7, title: "Seven" }], {
      updatedAt: 1234,
    });
    expect(lookupListedFeature(7)).toMatchObject({ feature: { id: 7 }, updatedAt: 1234 });
    await queryClient.invalidateQueries({ queryKey: ["/api/features"], refetchType: "none" });
    expect(lookupListedFeature(7)?.updatedAt).toBe(0);
  });
});

describe("handleAppEnvelope · app/ui_asks_changed", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lists the conversation's asks again, or every conversation's after a bare ping", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    expect(handleAppEnvelope("app", "ui_asks_changed", { feature_id: 3 })).toBe(true);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/features/3/ui-asks"] });
    // Its Home tab lists the same asks among the conversation's objects.
    expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/features/3/objects"] });

    expect(handleAppEnvelope("app", "ui_asks_changed", {})).toBe(true);
    const predicate = getInvalidatePredicate(spy.mock.lastCall?.[0]);
    expect(predicate({ queryKey: ["/api/features/9/ui-asks", "req-1"] })).toBe(true);
    expect(predicate({ queryKey: ["/api/features/9/objects"] })).toBe(true);
    expect(predicate({ queryKey: ["/api/sessions/9/prompt-queue"] })).toBe(false);
  });
});

describe("handleAppEnvelope · app/quotas_changed", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads again what the event names, or everything after a lagged stream", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    handleAppEnvelope("app", "quotas_changed", { provider: "claude_code" });
    handleAppEnvelope("app", "quotas_changed", { feature_id: 7 });
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ["/api/quotas", { provider: "claude_code" }],
      ["/api/features/7/quota-pause"],
    ]);
    spy.mockClear();
    handleAppEnvelope("app", "quotas_changed", {});
    expect(spy.mock.calls[0]?.[0]?.queryKey).toEqual(["/api/quotas"]);
    const predicate = getInvalidatePredicate(spy.mock.calls[1]?.[0]);
    expect(predicate({ queryKey: ["/api/features/9/quota-pause"] })).toBe(true);
    expect(predicate({ queryKey: ["/api/features/9"] })).toBe(false);
  });
});

describe("handleAppEnvelope · app/session_goal_changed", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads the conversation's goal again, or every goal after a lagged stream", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    handleAppEnvelope("app", "session_goal_changed", { session_id: 7 });
    expect(spy).toHaveBeenLastCalledWith({ queryKey: ["/api/sessions/7/goal"] });

    handleAppEnvelope("app", "session_goal_changed", {});
    const predicate = getInvalidatePredicate(spy.mock.calls[1]?.[0]);
    expect(predicate({ queryKey: ["/api/sessions/9/goal"] })).toBe(true);
    expect(predicate({ queryKey: ["/api/sessions/9/prompt-queue"] })).toBe(false);
  });
});
