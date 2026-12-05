// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSwipeUpTracker, scrollsWithin } from "./useSwipeUpToClose";

const up = (deltaY: number, claimed = false) => ({ deltaY, claimed: () => claimed });

/** Feeds events 16 ms apart, like a trackpad, and returns the index of the first close. */
function feed(samples: ReturnType<typeof up>[], startAt = 1_000): number {
  const track = createSwipeUpTracker();
  return samples.findIndex((sample, i) => track({ ...sample, at: startAt + i * 16 }));
}

describe("createSwipeUpTracker", () => {
  it("closes once a push up travels far enough", () => {
    expect(feed([up(20), up(20), up(20)])).toBe(2);
  });

  it("closes only once per gesture", () => {
    const track = createSwipeUpTracker();
    const closes = [0, 1, 2, 3, 4, 5].filter((i) => track({ ...up(40), at: i }));

    expect(closes).toEqual([1]);
  });

  it("never closes on a pull down, which also takes back travel", () => {
    expect(feed([up(-80), up(-80)])).toBe(-1);
    expect(feed([up(40), up(-30), up(40)])).toBe(-1);
  });

  it("leaves a gesture that was claimed alone, momentum included", () => {
    expect(feed([up(30, true), up(30), up(30), up(30)])).toBe(-1);
  });

  it("stops asking whether events are claimed once the gesture is lost", () => {
    const track = createSwipeUpTracker();
    const claimed = vi.fn(() => true);
    for (let i = 0; i < 5; i++) track({ deltaY: 30, at: i * 16, claimed });

    expect(claimed).toHaveBeenCalledTimes(1);
  });

  it("starts a fresh gesture after a pause", () => {
    const track = createSwipeUpTracker();
    expect(track({ ...up(30, true), at: 0 })).toBe(false);
    expect(track({ ...up(60), at: 100 })).toBe(false);

    expect(track({ ...up(60), at: 400 })).toBe(true);
  });
});

describe("scrollsWithin", () => {
  afterEach(() => document.body.replaceChildren());

  function scroller(
    scrollTop: number,
    overflowY = "auto",
  ): { row: HTMLElement; root: HTMLElement } {
    const root = document.createElement("div");
    const list = document.createElement("div");
    const row = document.createElement("span");
    list.style.overflowY = overflowY;
    Object.defineProperties(list, {
      scrollHeight: { value: 600 },
      clientHeight: { value: 400 },
      scrollTop: { value: scrollTop },
    });
    list.append(row);
    root.append(list);
    // Computed styles only apply to attached elements.
    document.body.append(root);
    return { row, root };
  }

  it("sees a list that can still scroll in the wheel's direction", () => {
    const top = scroller(0);
    expect(scrollsWithin(top.row, top.root, 10)).toBe(true);
    expect(scrollsWithin(top.row, top.root, -10)).toBe(false);

    const bottom = scroller(200);
    expect(scrollsWithin(bottom.row, bottom.root, 10)).toBe(false);
    expect(scrollsWithin(bottom.row, bottom.root, -10)).toBe(true);
  });

  it("ignores clipped content and horizontal wheels", () => {
    const clipped = scroller(0, "hidden");
    expect(scrollsWithin(clipped.row, clipped.root, 10)).toBe(false);

    const top = scroller(0);
    expect(scrollsWithin(top.row, top.root, 0)).toBe(false);
  });
});
