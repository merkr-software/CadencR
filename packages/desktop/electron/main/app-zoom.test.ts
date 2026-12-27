import { afterEach, describe, expect, it, vi } from "vitest";
import { AppZoom, appZoom, readStoredAppZoom } from "./app-zoom";
import { setRuntimeConfig } from "./runtime-config";

const config = { baseUrl: "http://127.0.0.1:5005", authToken: "secret" };

function respond(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

describe("app zoom", () => {
  it("knows no factor until the renderer applies one or the setting is read", () => {
    const zoom = new AppZoom();
    expect(zoom.current()).toBeNull();
    zoom.remember(1.3);
    expect(zoom.current()).toBe(1.3);
  });

  it("tells who follows it about each new factor, once", () => {
    const zoom = new AppZoom();
    const follow = vi.fn();
    zoom.onChange(follow);
    zoom.remember(1.3);
    zoom.remember(1.3);
    zoom.remember(1);
    expect(follow.mock.calls).toEqual([[1.3], [1]]);
  });

  it("opens at the stored desktop level, read with the service credential", async () => {
    const zoom = new AppZoom();
    const fetchImpl = respond({ value: "120" });
    await zoom.loadStoredLevel(config, fetchImpl);
    expect(zoom.current()).toBe(1.2);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("http://127.0.0.1:5005/api/workspace/settings/zoom_global");
    expect(init?.headers).toEqual({ "x-cadencr-token": "secret" });
    // Bounded, and the credential never follows a redirect.
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
  });

  it.each([
    [null, 1],
    ["abc", 1],
    ["1000", 2],
  ])("reads the stored value %j as the factor %d", async (value, factor) => {
    const zoom = new AppZoom();
    await zoom.loadStoredLevel(config, respond({ value }));
    expect(zoom.current()).toBe(factor);
  });

  it("does not read again once a factor is known, as after a service restart", async () => {
    const zoom = new AppZoom();
    zoom.remember(1.5);
    const fetchImpl = respond({ value: "120" });
    await zoom.loadStoredLevel(config, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(zoom.current()).toBe(1.5);
  });

  it("keeps a factor the renderer applied while the read was out", async () => {
    const zoom = new AppZoom();
    const fetchImpl = vi.fn<typeof fetch>(() => {
      zoom.remember(1.5);
      return Promise.resolve(new Response(JSON.stringify({ value: "120" })));
    });
    await zoom.loadStoredLevel(config, fetchImpl);
    expect(zoom.current()).toBe(1.5);
  });

  it("rejects without a credential, on an HTTP error or a malformed answer", async () => {
    const zoom = new AppZoom();
    const fetchImpl = respond({ value: "120" });
    await expect(zoom.loadStoredLevel({ ...config, authToken: null }, fetchImpl)).rejects.toThrow(
      /credential/,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(zoom.loadStoredLevel(config, respond({}, 500))).rejects.toThrow(/HTTP 500/);
    await expect(zoom.loadStoredLevel(config, respond({ value: 120 }))).rejects.toThrow();
    expect(zoom.current()).toBeNull();
  });
});

describe("reading the stored app zoom at startup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens at the default level instead of failing startup when the read fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setRuntimeConfig({ baseUrl: "http://127.0.0.1:5005", authToken: "secret" });
    vi.stubGlobal("fetch", () => Promise.reject(new Error("connection refused")));

    await expect(readStoredAppZoom()).resolves.toBeUndefined();

    expect(appZoom.current()).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "The window opens at the default zoom: its setting could not be read.",
      expect.objectContaining({ message: "connection refused" }),
    );
  });
});
