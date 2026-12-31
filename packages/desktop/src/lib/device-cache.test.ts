// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

import { DeviceCache } from "./device-cache";

const KEY = "cadencr.test.v1";

function cache(maxEntries = 10) {
  return new DeviceCache<number, [string, number]>({
    storageKey: KEY,
    maxEntries,
    rowSchema: z.tuple([z.string(), z.number()]),
    toRow: (key, value) => [key, value],
    fromRow: (row) => row,
    resetNotice: () => "Reset",
    saveFailure: () => "Not saved",
    isSaved: (key) => !key.startsWith("session:"),
  });
}

const stored = new Map<string, string>();
const setItem = vi.fn((key: string, value: string) => void stored.set(key, value));
const saved = (): unknown => JSON.parse(stored.get(KEY) ?? "null");

beforeEach(() => {
  vi.useFakeTimers();
  stored.clear();
  setItem.mockClear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem,
    removeItem: (key: string) => stored.delete(key),
  });
  toastError.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DeviceCache", () => {
  it("answers after a restart what it learned before", () => {
    cache().set("a", 1);
    vi.advanceTimersByTime(2000);
    expect(cache().get("a")).toBe(1);
  });

  it("saves a burst in one write, without the session's own entries", () => {
    const entries = cache();
    entries.set("a", 1);
    entries.set("session:b", 2);
    entries.set("c", 3);
    vi.advanceTimersByTime(2000);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual([
      ["a", 1],
      ["c", 3],
    ]);
    expect(entries.get("session:b")).toBe(2);
  });

  it("saves what it still holds when the app goes to the background", () => {
    cache().set("a", 1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(saved()).toEqual([["a", 1]]);
  });

  it("keeps the entries used last", () => {
    const entries = cache(2);
    entries.set("a", 1);
    entries.set("b", 2);
    entries.get("a");
    entries.set("c", 3);
    expect([entries.get("a"), entries.get("b"), entries.get("c")]).toEqual([1, undefined, 3]);
  });

  it("says that unreadable entries were dropped, and works on", () => {
    stored.set(KEY, '[["a","not a number"]]');
    const entries = cache();
    expect(entries.get("a")).toBeUndefined();
    expect(toastError).toHaveBeenCalledWith("Reset");
    entries.set("a", 1);
    expect(entries.get("a")).toBe(1);
  });

  it("reports a failed save once, and still serves the session", () => {
    setItem.mockImplementationOnce(() => {
      throw new Error("quota");
    });
    const entries = cache();
    entries.set("a", 1);
    vi.advanceTimersByTime(2000);
    entries.set("b", 2);
    vi.advanceTimersByTime(2000);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(entries.get("a")).toBe(1);
  });
});
