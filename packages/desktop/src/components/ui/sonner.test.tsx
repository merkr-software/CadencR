import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@/test-utils";
import { toast } from "sonner";
import { Toaster } from "./sonner";

// Sonner adds a toast to the Toaster in a `setTimeout` but delivers a dismissal
// through two animation frames. Electron can run both frames before the timer,
// so these tests drive the two queues separately.
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;

function runFrame(): void {
  const due = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of due) callback(performance.now());
  });
}

function runTimers(): void {
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

function shownToasts(): string[] {
  return [...document.querySelectorAll("[data-sonner-toast]")].map((el) => el.textContent ?? "");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
  render(<Toaster />);
});

afterEach(() => {
  toast.dismiss();
  frames.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Toaster", () => {
  it("never shows a toast whose dismissal ran before its deferred add", () => {
    const id = toast.loading("Opening fast.ts…");
    toast.dismiss(id);
    runFrame();
    runFrame();
    runTimers();
    runTimers();

    expect(shownToasts()).toEqual([]);
  });

  it("removes a toast dismissed after it was shown", () => {
    const id = toast.loading("Opening slow.ts…");
    runTimers();
    expect(shownToasts()).toEqual(["Opening slow.ts…"]);

    toast.dismiss(id);
    runFrame();
    runFrame();
    runTimers();

    expect(shownToasts()).toEqual([]);
  });

  it("shows a toast created again under a dismissed id", () => {
    const id = toast.loading("Updating…");
    toast.dismiss(id);
    runFrame();
    runFrame();
    toast.success("Updated", { id });
    runTimers();

    expect(shownToasts()).toEqual(["Updated"]);
  });
});
