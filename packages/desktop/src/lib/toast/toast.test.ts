import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiTrans } from "@/lib/i18n/ui";
import { toast } from "./index";
import { isHeldToast, toastLifetime } from "./lifetime";
import { closeAllToasts, closeToast, liveToasts, TOAST_EXIT_MS, useToastStore } from "./store";

const titles = (): unknown[] => liveToasts().map((shown) => shown.title);

beforeEach(() => {
  vi.useFakeTimers();
  toast.dismiss();
  useToastStore.setState({ toasts: [] });
});
afterEach(() => vi.useRealTimers());

describe("identical toasts", () => {
  it("counts a toast that says the same thing instead of adding it", () => {
    const first = toast.error("Couldn't push", { scope: { featureId: 1 } });
    const second = toast.error("Couldn't push", { scope: { featureId: 1 } });

    expect(second).toBe(first);
    expect(liveToasts()).toMatchObject([{ count: 2 }]);
  });

  it("compares translated copy by its key and its values", () => {
    const connected = (name: string) =>
      createElement(UiTrans, { i18nKey: "x", defaults: "{{name}} connected", values: { name } });
    toast(connected("iPhone"));
    toast(connected("iPhone"));
    toast(connected("iPad"));

    expect(liveToasts().map((shown) => shown.count)).toEqual([2, 1]);
  });

  it("keeps apart what differs by its tone, its detail or its conversation", () => {
    toast.error("Failed", { scope: { featureId: 1 } });
    toast.error("Failed", { scope: { featureId: 2 } });
    toast.error("Failed", { description: "Timed out" });
    toast.warning("Failed");

    expect(liveToasts()).toHaveLength(4);
  });

  it("never merges toasts that stand for their own event", () => {
    const undo = { label: "Undo", onClick: vi.fn() };
    toast.success("Archived", { action: undo });
    toast.success("Archived", { action: undo });
    const work = toast.loading("Opening…");

    expect(toast.loading("Opening…")).not.toBe(work);
    expect(liveToasts()).toHaveLength(4);
  });

  it("says it again once the first one is gone", () => {
    toast.info("Copied");
    toast.dismiss();
    toast.info("Copied");

    expect(liveToasts()).toMatchObject([{ count: 1 }]);
  });
});

describe("a toast with an id", () => {
  it("is replaced whole by its next stage, except where it happened", () => {
    toast.loading("Pushing…", { id: "push", scope: { featureId: 1 }, description: "origin/main" });
    toast.success("Pushed", { id: "push" });

    expect(liveToasts()).toHaveLength(1);
    expect(liveToasts()[0]).toMatchObject({ tone: "success", title: "Pushed", count: 1 });
    expect(liveToasts()[0]?.description).toBeUndefined();
    expect(liveToasts()[0]?.scope).toEqual({ featureId: 1 });
  });

  it("is no toast's scope when it names neither a project nor a conversation", () => {
    toast.info("Saved", { scope: { projectId: null, featureId: null } });

    expect(liveToasts()[0]?.scope).toBeUndefined();
  });

  it("ranks after everything shown before it, each time it is shown", () => {
    toast.info("Sync", { id: "sync" });
    const [first] = liveToasts();
    toast.info("Other");
    toast.dismiss("sync");
    toast.info("Sync", { id: "sync" });
    const [other, again] = liveToasts();

    expect(again.revision).toBeGreaterThan(other.revision);
    expect(other.revision).toBeGreaterThan(first.revision);
  });

  it("follows a promise to its outcome", async () => {
    const work = Promise.withResolvers<number>();
    toast.promise(work.promise, {
      loading: "Closing…",
      success: (count) => `Closed ${count}`,
      error: "Failed",
    });
    expect(liveToasts()).toMatchObject([{ tone: "loading" }]);
    work.resolve(3);
    await vi.runAllTimersAsync();

    expect(liveToasts()).toMatchObject([{ tone: "success", title: "Closed 3" }]);
  });
});

describe("closing", () => {
  it("tells the caller the user closed it, and leaves the list once out", () => {
    const onDismiss = vi.fn();
    const id = toast.error("Failed", { onDismiss });
    closeToast(id);

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(titles()).toEqual([]);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(TOAST_EXIT_MS);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("does not call back when the app closes it", () => {
    const onDismiss = vi.fn();
    toast.dismiss(toast.error("Failed", { onDismiss }));

    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("hides work in progress until its outcome", () => {
    toast.loading("Archiving…", { id: "archive" });
    closeToast("archive");
    toast.loading("Removing the worktree…", { id: "archive" });
    expect(titles()).toEqual([]);

    toast.success("Archived", { id: "archive" });
    expect(titles()).toEqual(["Archived"]);
    toast.loading("Archiving…", { id: "archive" });
    expect(titles()).toEqual(["Archiving…"]);
  });

  it("still says where the work of a hidden toast ran", () => {
    toast.loading("Archiving…", { id: "archive", scope: { projectId: 1, featureId: 2 } });
    closeToast("archive");
    toast.loading("Removing the worktree…", { id: "archive" });
    toast.success("Archived", { id: "archive" });

    expect(liveToasts()[0]?.scope).toEqual({ projectId: 1, featureId: 2 });
  });

  it("closes everything at once", () => {
    toast.error("One");
    toast.loading("Two");
    closeAllToasts();

    expect(titles()).toEqual([]);
  });

  it("keeps a toast shown again while it was leaving", () => {
    toast.info("Failed", { id: "x" });
    toast.dismiss("x");
    toast.info("Failed again", { id: "x" });
    vi.advanceTimersByTime(TOAST_EXIT_MS);

    expect(titles()).toEqual(["Failed again"]);
  });
});

describe("time on screen", () => {
  it("is short for what went well and longer for what asks for something", () => {
    const passing = toastLifetime({ tone: "success" });
    const action = { label: "Undo", onClick: vi.fn() };

    expect(toastLifetime({ tone: "error" })).toBeGreaterThan(passing);
    expect(toastLifetime({ tone: "success", action })).toBeGreaterThan(passing);
    expect(toastLifetime({ tone: "error", duration: 20_000 })).toBe(20_000);
    expect(toastLifetime({ tone: "loading", duration: 1 })).toBe(Infinity);
    expect(isHeldToast({ tone: "info" })).toBe(false);
    expect(isHeldToast({ tone: "info", action })).toBe(true);
  });
});
