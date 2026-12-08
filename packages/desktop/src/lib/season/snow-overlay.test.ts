// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawSnowScene } from "./snow-render";
import { SHAKE_COOLDOWN_MS } from "./shake-triggers";
import { SnowSimulation } from "./snow-simulation";
import { startSnowOverlay } from "./snow-overlay";
import { CALM_INTENSITY } from "./season-intensity";
import { measureSurfaces, scanSeasonSurfaces, scrollerGroup } from "./surfaces";

vi.mock("./snow-render", () => ({ drawSnowScene: vi.fn() }));
vi.mock("./surfaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./surfaces")>()),
  scanSeasonSurfaces: vi.fn(() => []),
  measureSurfaces: vi.fn(() => []),
}));

const FRAME_MS = 16;

/** Lets the observer's microtask run, then plays frames past the rescan throttle. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(10 * FRAME_MS);
}

describe("startSnowOverlay surface rescans", () => {
  let stop: () => void;
  let host: HTMLElement;

  beforeEach(async () => {
    vi.useFakeTimers();
    host = document.createElement("section");
    host.innerHTML = `<p>streamed text</p><div id="box" data-season-surface="box"></div>`;
    document.body.append(host);
    const canvas = document.createElement("canvas");
    const ctx = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
    stop = startSnowOverlay(canvas, ctx, {
      readIntensity: () => CALM_INTENSITY,
      onError: vi.fn(),
    });
    await settle();
    vi.mocked(scanSeasonSurfaces).mockClear();
  });

  afterEach(() => {
    stop();
    host.remove();
    vi.useRealTimers();
  });

  it("rescans when a box is added to or removed from the page", async () => {
    host.append(document.createElement("div"));
    await settle();
    expect(scanSeasonSurfaces).toHaveBeenCalledTimes(1);
  });

  it("rescans when a pane gains or loses focus", async () => {
    host.querySelector("#box")?.setAttribute("data-season-inert", "");
    await settle();
    expect(scanSeasonSurfaces).toHaveBeenCalledTimes(1);
  });

  it("ignores text and styling churn between the periodic rescans", async () => {
    const text = host.querySelector("p")!;
    text.firstChild!.nodeValue = "streamed text, a little longer";
    host.querySelector("#box")?.setAttribute("style", "height: 40px");
    host.querySelector("#box")?.classList.add("busy");
    await settle();
    expect(scanSeasonSurfaces).not.toHaveBeenCalled();
  });

  it("keeps a continuous scroll in an unmarked viewport off the per-frame path", async () => {
    const viewport = host.querySelector("p")!;
    // A terminal or any plain scroller: 60 scroll events over 60 frames.
    for (let frame = 0; frame < 60; frame++) {
      viewport.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    }
    // The document is scanned on the throttle, not once per frame.
    expect(vi.mocked(scanSeasonSurfaces).mock.calls.length).toBeLessThanOrEqual(8);
  });

  it("re-measures only the scroller that moved, without a document scan", async () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-season-clip", "");
    const box = document.createElement("div");
    box.setAttribute("data-season-surface", "prompt-box");
    scroller.append(box);
    host.append(scroller);
    // The real scrollerGroup names the group the overlay indexes a scan by.
    const group = scrollerGroup(scroller);
    if (group == null) throw new Error("the scroller is not a clip scroller");
    const entry = { rect: { id: "prompt-box", x: 0, y: 10, width: 100, group }, element: box };
    vi.mocked(scanSeasonSurfaces).mockReturnValue([entry]);
    // Land that surface first.
    box.setAttribute("data-state", "open");
    await settle();
    vi.mocked(scanSeasonSurfaces).mockClear();
    vi.mocked(measureSurfaces).mockClear();

    scroller.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(measureSurfaces).toHaveBeenCalledWith([entry]);
    // Re-measuring that one scroller never needs the document-wide scan.
    expect(scanSeasonSurfaces).not.toHaveBeenCalled();
  });

  it("shakes only the scroller that was thrown, never the whole window", async () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-season-clip", "");
    host.append(scroller);
    const shakeEverywhere = vi.spyOn(SnowSimulation.prototype, "shake");
    const shakeZone = vi.spyOn(SnowSimulation.prototype, "shakeZone");
    // happy-dom does not lay out, so the box and the offset a real scroller
    // reports are faked here; the overlay only ever reads them back.
    let offset = 0;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => offset,
    });
    scroller.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        top: 0,
        left: 0,
        right: 400,
        bottom: 300,
      }) as DOMRect;

    // The overlay ignores shakes for its first cooldown after starting.
    await vi.advanceTimersByTimeAsync(SHAKE_COOLDOWN_MS + FRAME_MS);

    // ~6000 px/s: three 100 px steps one frame apart, well over the full-shake
    // threshold, and inside the cooldown so only the first one counts.
    for (let i = 0; i < 3; i++) {
      offset += 100;
      scroller.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    }

    expect(shakeEverywhere).not.toHaveBeenCalled();
    expect(shakeZone).toHaveBeenCalledTimes(1);
    expect(shakeZone.mock.calls[0]?.[0]).not.toBeNull();
    expect(shakeZone.mock.calls[0]?.[0]).toMatchObject({ x: 0, y: 0, width: 400, height: 300 });
    shakeEverywhere.mockRestore();
    shakeZone.mockRestore();
  });

  it("still rescans on its own, so nothing stays stale for long", async () => {
    await vi.advanceTimersByTimeAsync(1300);
    expect(scanSeasonSurfaces).toHaveBeenCalled();
  });
});

describe("startSnowOverlay frame failure", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases the timer, the observer and the listeners when a frame throws", async () => {
    vi.useFakeTimers();
    const host = document.createElement("section");
    document.body.append(host);
    const canvas = document.createElement("canvas");
    const ctx = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
    const onError = vi.fn();
    const stop = startSnowOverlay(canvas, ctx, {
      readIntensity: () => CALM_INTENSITY,
      onError,
    });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10 * FRAME_MS);
    vi.mocked(scanSeasonSurfaces).mockClear();

    vi.mocked(drawSnowScene).mockImplementationOnce(() => {
      throw new Error("canvas lost");
    });
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Nothing wakes up again, and the cleanup the caller still holds is harmless.
    await vi.advanceTimersByTimeAsync(2000);
    host.append(document.createElement("div"));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(scanSeasonSurfaces).not.toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
    host.remove();
  });
});
