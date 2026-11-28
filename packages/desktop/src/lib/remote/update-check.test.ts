// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isUpdateAvailable } from "./update-check";

function mockServed(buildId: string): ReturnType<typeof vi.fn> {
  const fetchSpy = vi.fn(async () => ({
    ok: true,
    json: async () => ({ schemaVersion: 1, buildId }),
  }));
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

describe("isUpdateAvailable", () => {
  beforeEach(() => {
    document.head.innerHTML = `<script type="module" crossorigin src="./assets/index-RUNNING.js"></script>`;
    vi.stubGlobal("__APP_BUILD_ID__", "commit-a-darwin-111");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.head.innerHTML = "";
  });

  it("reads build-info.json and is true when the served buildId differs from the running one", async () => {
    const fetchSpy = mockServed("commit-b-darwin-222");
    expect(await isUpdateAvailable()).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(`${location.origin}/build-info.json`, {
      cache: "no-store",
    });
  });

  it("is false when the served buildId matches the running one", async () => {
    mockServed("commit-a-darwin-111");
    expect(await isUpdateAvailable()).toBe(false);
  });

  it("is false (and does not fetch) when no hashed entry is running (dev build)", async () => {
    document.head.innerHTML = `<script type="module" src="/src/main.tsx"></script>`;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await isUpdateAvailable()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is false and leaves a breadcrumb when the check fails transiently", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    expect(await isUpdateAvailable()).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("is false when build-info.json returns a non-OK response", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })),
    );
    expect(await isUpdateAvailable()).toBe(false);
  });
});
