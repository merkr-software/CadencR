// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribe, unsubscribe } from "@/api/generated";
import { disablePush, enablePush } from "./push-subscribe";

vi.mock("@/api/generated", () => ({
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  vapidKey: async () => ({ public_key: "AQID" }),
}));
vi.mock("@/lib/remote/push-register", () => ({ isPushSupported: () => true }));
vi.mock("@/lib/is-ios", () => ({ isIos: () => false }));
vi.mock("@/hooks/useFullscreen", () => ({ detectStandalone: () => false }));

const legacy = "cadencr.pushVapidKey";

function subscription(key: number[] | null, id: string) {
  const endpoint = "https://example.org/push/" + id;
  return {
    endpoint,
    options: { applicationServerKey: key && Uint8Array.from(key).buffer },
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint, keys: { p256dh: "p-" + id, auth: "a-" + id } }),
  };
}

function setup(key: number[] | null) {
  const old = subscription(key, "old");
  const fresh = subscription([1, 2, 3], "fresh");
  const register = vi.fn(async () => fresh);
  const pushManager = { getSubscription: async () => old, subscribe: register };
  vi.stubGlobal("Notification", { requestPermission: async () => "granted" });
  vi.stubGlobal("navigator", { serviceWorker: { ready: Promise.resolve({ pushManager }) } });
  return { old, register, fresh };
}

describe("Web Push key rotation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    localStorage.removeItem(legacy);
  });

  it("reuses a matching subscription without a stored public key", async () => {
    const { old, register } = setup([1, 2, 3]);
    await enablePush();
    expect(old.unsubscribe).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledExactlyOnceWith(old.toJSON());
    expect(localStorage.getItem(legacy)).toBeNull();
  });

  it("keeps the original endpoint for retry when server cleanup fails", async () => {
    const { old, register } = setup(null);
    vi.mocked(unsubscribe).mockRejectedValueOnce(new Error("offline"));
    await expect(enablePush()).rejects.toThrow("offline");
    expect(old.unsubscribe).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    await disablePush();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    expect(old.unsubscribe).toHaveBeenCalledOnce();
  });

  it("still enables push if storage is blocked", async () => {
    const { old } = setup([1, 2, 3]);
    const remove = vi.spyOn(localStorage, "removeItem").mockImplementationOnce(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      await enablePush();
      expect(subscribe).toHaveBeenCalledExactlyOnceWith(old.toJSON());
    } finally {
      remove.mockRestore();
    }
  });

  it.each([[1, 2, 4], [1, 2], null].map((key) => ({ key })))(
    "replaces a stale or missing browser key ($key) despite a matching legacy value",
    async ({ key }) => {
      const { old, register, fresh } = setup(key);
      localStorage.setItem(legacy, "AQID");
      await enablePush();
      expect(old.unsubscribe).toHaveBeenCalledOnce();
      expect(register).toHaveBeenCalledWith({
        userVisibleOnly: true,
        applicationServerKey: Uint8Array.from([1, 2, 3]),
      });
      expect(unsubscribe).toHaveBeenCalledExactlyOnceWith({ endpoint: old.endpoint });
      expect(unsubscribe).toHaveBeenCalledBefore(old.unsubscribe);
      expect(subscribe).toHaveBeenCalledExactlyOnceWith(fresh.toJSON());
      expect(localStorage.getItem(legacy)).toBeNull();
    },
  );
});
