// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyLightboxImage } from "./lightbox-actions";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast }));

const png = new Blob(["png"], { type: "image/png" });
let written: Blob | undefined;

beforeEach(() => {
  toast.success.mockClear();
  toast.error.mockClear();
  written = undefined;
  HTMLImageElement.prototype.decode = () => Promise.resolve();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(png));
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    },
  );
  const write = async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
    written = await item.items["image/png"];
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("copyLightboxImage", () => {
  it("copies a blob URL without fetching it, which the CSP forbids", async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchSpy);
    await copyLightboxImage("blob:image");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(written).toBe(png);
    expect(toast.success).toHaveBeenCalledOnce();
  });

  it("says why an image could not be copied", async () => {
    HTMLImageElement.prototype.decode = () => Promise.reject(new Error("cannot decode"));
    await copyLightboxImage("blob:broken");
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: "cannot decode" }),
    );
  });
});
