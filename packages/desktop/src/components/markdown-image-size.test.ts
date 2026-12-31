// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentImageKey,
  imageBox,
  knownImageSize,
  rememberServedImageSizes,
} from "./markdown-image-size";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

const STORAGE_KEY = "cadencr.markdown-image-sizes.v1";

/** A device's storage; happy-dom's own proxies its methods past any spy. */
function fakeStorage(setItem: (key: string, value: string) => void = () => {}) {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      setItem(key, value);
      items.set(key, value);
    }),
    removeItem: (key: string) => items.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
}

/** The module keeps its cache for the session: each test loads a fresh one. */
async function freshModule() {
  vi.resetModules();
  return import("./markdown-image-size");
}

describe("markdown image sizes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a learned size for a restart, saved in one write after a burst", async () => {
    const storage = fakeStorage();
    const sizes = await freshModule();
    sizes.rememberImageSize("agent-image:7:/tmp/a.png", { width: 1280, height: 800 });
    sizes.rememberImageSize("agent-image:7:/tmp/b.png", { width: 640, height: 480 });
    expect(storage.setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2000);
    expect(storage.setItem).toHaveBeenCalledTimes(1);

    const restarted = await freshModule();
    expect(restarted.knownImageSize("agent-image:7:/tmp/b.png")).toEqual({
      width: 640,
      height: 480,
    });
  });

  it("keeps an inline source's size for the session only, and no unsized image", async () => {
    const storage = fakeStorage();
    const sizes = await freshModule();
    const screenshot = sizes.inlineImageSizeKey(`data:image/png;base64,${"A".repeat(2000)}`);
    const badge = sizes.inlineImageSizeKey("data:image/gif;base64,R0lGODlhAQABAAAAACw=");
    const blob = sizes.inlineImageSizeKey("blob:http://localhost:1420/3f6c");
    sizes.rememberImageSize(screenshot, { width: 10, height: 10 });
    sizes.rememberImageSize(badge, { width: 1, height: 1 });
    sizes.rememberImageSize(blob, { width: 4, height: 3 });
    sizes.rememberImageSize("agent-image:7:/tmp/icon.svg", { width: 0, height: 0 });
    vi.advanceTimersByTime(2000);

    expect(sizes.knownImageSize(screenshot)).toEqual({ width: 10, height: 10 });
    expect(screenshot.length).toBeLessThan(40);
    expect(sizes.knownImageSize(blob)).toEqual({ width: 4, height: 3 });
    expect(sizes.knownImageSize("agent-image:7:/tmp/icon.svg")).toBeUndefined();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("forgets the size of an image that no longer loads, for a restart too", async () => {
    fakeStorage();
    const sizes = await freshModule();
    sizes.rememberImageSize("agent-image:7:/tmp/gone.png", { width: 1280, height: 800 });
    vi.advanceTimersByTime(2000);

    sizes.forgetImageSize("agent-image:7:/tmp/gone.png");
    vi.advanceTimersByTime(2000);

    expect(sizes.knownImageSize("agent-image:7:/tmp/gone.png")).toBeUndefined();
    const restarted = await freshModule();
    expect(restarted.knownImageSize("agent-image:7:/tmp/gone.png")).toBeUndefined();
  });

  it("saves sizes still waiting on the delay when the window goes", async () => {
    const storage = fakeStorage();
    const sizes = await freshModule();
    sizes.rememberImageSize("agent-image:7:/tmp/late.png", { width: 640, height: 480 });

    window.dispatchEvent(new Event("pagehide"));

    expect(storage.setItem).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("keeps the sizes seen most recently once full, a read counting as seen", async () => {
    fakeStorage();
    const sizes = await freshModule();
    sizes.rememberImageSize("agent-image:7:/tmp/0.png", { width: 1, height: 1 });
    for (let index = 1; index < 1000; index += 1) {
      sizes.rememberImageSize(`agent-image:7:/tmp/${index}.png`, { width: 1, height: 1 });
    }
    // The open conversation's image is read again as its row renders.
    sizes.knownImageSize("agent-image:7:/tmp/0.png");
    sizes.rememberImageSize("agent-image:7:/tmp/new.png", { width: 1, height: 1 });

    expect(sizes.knownImageSize("agent-image:7:/tmp/0.png")).toBeDefined();
    expect(sizes.knownImageSize("agent-image:7:/tmp/1.png")).toBeUndefined();
  });

  it("says once that sizes could not be saved, and keeps them for the session", async () => {
    fakeStorage(() => {
      throw new Error("quota exceeded");
    });
    const sizes = await freshModule();
    sizes.rememberImageSize("agent-image:7:/tmp/a.png", { width: 100, height: 50 });
    vi.advanceTimersByTime(2000);
    sizes.rememberImageSize("agent-image:7:/tmp/b.png", { width: 100, height: 50 });
    vi.advanceTimersByTime(2000);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0]?.[0]).toContain("quota exceeded");
    expect(sizes.knownImageSize("agent-image:7:/tmp/b.png")).toEqual({ width: 100, height: 50 });
  });

  it("drops unreadable saved sizes with a notice instead of failing every read", async () => {
    const storage = fakeStorage();
    storage.setItem(STORAGE_KEY, "{not json");
    const sizes = await freshModule();

    expect(sizes.knownImageSize("agent-image:7:/tmp/a.png")).toBeUndefined();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("imageBox", () => {
  const natural = { width: 1280, height: 800 };

  it("is the natural size when the markdown gives no width", () => {
    expect(imageBox(natural, undefined, undefined)).toEqual(natural);
    // `height: auto` overrides a lone height attribute once the image loads.
    expect(imageBox(natural, undefined, "400")).toEqual(natural);
    expect(imageBox(undefined, undefined, undefined)).toBeNull();
  });

  it("fits a given width to the natural ratio, whatever height is given", () => {
    expect(imageBox(natural, "320", undefined)).toEqual({ width: 320, height: 200 });
    expect(imageBox(natural, 300, "100")).toEqual({ width: 300, height: 188 });
  });

  it("takes both given sides until the ratio is known, and reserves nothing for a percentage", () => {
    expect(imageBox(undefined, "300", "100")).toEqual({ width: 300, height: 100 });
    expect(imageBox(undefined, "320", undefined)).toBeNull();
    expect(imageBox(natural, "50%", undefined)).toBeNull();
  });
});

describe("rememberServedImageSizes", () => {
  it("sizes an image under the source its row renders with, percent-encoded or not", () => {
    rememberServedImageSizes(7, [{ src: "/tmp/après 1.png", width: 1206, height: 2622 }]);
    expect(knownImageSize(agentImageKey(7, "/tmp/apr%C3%A8s%201.png"))).toEqual({
      width: 1206,
      height: 2622,
    });
  });

  it("keeps the images of two conversations apart", () => {
    rememberServedImageSizes(1, [{ src: "shot.png", width: 10, height: 20 }]);
    expect(knownImageSize(agentImageKey(2, "shot.png"))).toBeUndefined();
  });

  it("accepts a page without images, and a source that is no valid encoding", () => {
    rememberServedImageSizes(1, undefined);
    rememberServedImageSizes(1, [{ src: "/tmp/100%.png", width: 5, height: 5 }]);
    expect(knownImageSize(agentImageKey(1, "/tmp/100%.png"))).toEqual({ width: 5, height: 5 });
  });
});
