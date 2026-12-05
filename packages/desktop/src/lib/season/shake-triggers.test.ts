// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  createScrollVelocityTracker,
  createWindowMotionTracker,
  scrollDisturbance,
  scrollShakeStrength,
  windowShakeStrength,
} from "./shake-triggers";

describe("scrollShakeStrength", () => {
  it("ignores ordinary scrolling", () => {
    expect(scrollShakeStrength(300)).toBeNull();
    expect(scrollShakeStrength(2200)).toBeNull();
  });

  it("scales with how fast the scroll is, up to full strength", () => {
    const quick = scrollShakeStrength(2600);
    const frantic = scrollShakeStrength(9000);
    expect(quick).not.toBeNull();
    expect(frantic).toBe(1);
    expect(quick!).toBeLessThan(frantic!);
  });
});

describe("scrollDisturbance", () => {
  it("lets the snow ride along on a gentle scroll", () => {
    expect(scrollDisturbance(200)).toBeNull();
    expect(scrollDisturbance(450)).toBeNull();
  });

  it("knocks more snow off the harder the scroll", () => {
    const light = scrollDisturbance(600);
    const hard = scrollDisturbance(1500);
    const flung = scrollDisturbance(9000);
    expect(light).not.toBeNull();
    expect(hard).not.toBeNull();
    expect(flung).not.toBeNull();
    expect(light!.share).toBeLessThan(hard!.share);
    expect(hard!.share).toBeLessThan(flung!.share);
    expect(flung!.share).toBeCloseTo(1);
    expect(flung!.strength).toBeCloseTo(0.6);
  });

  it("starts well before the whole-window snow-globe shake of a fast scroll", () => {
    expect(scrollDisturbance(1000)).not.toBeNull();
    expect(scrollShakeStrength(1000)).toBeNull();
  });
});

describe("windowShakeStrength", () => {
  it("ignores a slow nudge of the window", () => {
    expect(windowShakeStrength(120)).toBeNull();
    expect(windowShakeStrength(450)).toBeNull();
  });

  it("shakes harder the faster the window is dragged", () => {
    const drag = windowShakeStrength(900);
    const fling = windowShakeStrength(8000);
    expect(drag).not.toBeNull();
    expect(fling).toBe(1);
    expect(drag!).toBeLessThan(fling!);
  });

  it("is more sensitive than a scroll: a moderate drag already shakes", () => {
    expect(windowShakeStrength(800)).not.toBeNull();
    expect(scrollShakeStrength(800)).toBeNull();
  });
});

describe("createWindowMotionTracker", () => {
  function trackerAt(positions: Array<{ x: number; y: number }>) {
    let i = 0;
    const sample = createWindowMotionTracker(() => positions[Math.min(i, positions.length - 1)]);
    return (nowMs: number) => {
      i += 1;
      return sample(nowMs);
    };
  }

  it("reports nothing while the window stays put", () => {
    const step = trackerAt([
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 100 },
    ]);
    expect(step(0)).toBeNull();
    expect(step(16)).toBeNull();
  });

  it("reports the displacement and speed of a move", () => {
    const step = trackerAt([
      { x: 100, y: 100 },
      { x: 130, y: 100 },
      { x: 160, y: 140 },
    ]);
    const first = step(1000);
    expect(first).toMatchObject({ dx: 30, dy: 0 });
    const second = step(1016);
    expect(second).toMatchObject({ dx: 30, dy: 40 });
    // 50 px in 16 ms.
    expect(second!.speed).toBeCloseTo(3125, 0);
  });

  it("measures speed against the previous move, not the previous frame", () => {
    // The OS can deliver a position update every other frame: 2 frames = 33 ms.
    const step = trackerAt([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ]);
    step(1000);
    expect(step(1016)).toBeNull();
    const move = step(1033);
    expect(move!.speed).toBeCloseTo((10 / 33) * 1000, 0);
  });

  it("does not mistake the first move after a long pause for a fling", () => {
    const step = trackerAt([
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 0 },
      { x: 8, y: 0 },
    ]);
    step(0);
    step(10_000);
    const move = step(20_000);
    expect(move!.speed).toBeLessThan(400);
  });
});

describe("createScrollVelocityTracker", () => {
  function scroller(): HTMLDivElement {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true, configurable: true });
    return el;
  }

  function scrollEvent(target: EventTarget): Event {
    return { target } as unknown as Event;
  }

  it("has no velocity on the first event of a scroller", () => {
    const measure = createScrollVelocityTracker();
    const el = scroller();
    el.scrollTop = 500;
    expect(measure(scrollEvent(el), 1000)).toBe(0);
  });

  it("measures px per second between two events", () => {
    const measure = createScrollVelocityTracker();
    const el = scroller();
    measure(scrollEvent(el), 1000);
    el.scrollTop = 100;
    expect(measure(scrollEvent(el), 1050)).toBeCloseTo(2000);
  });

  it("tracks each scroller separately", () => {
    const measure = createScrollVelocityTracker();
    const a = scroller();
    const b = scroller();
    measure(scrollEvent(a), 1000);
    measure(scrollEvent(b), 1000);
    a.scrollTop = 300;
    expect(measure(scrollEvent(b), 1100)).toBe(0);
    expect(measure(scrollEvent(a), 1100)).toBeCloseTo(3000);
  });

  it("ignores events whose target isn't a measurable scroller", () => {
    const measure = createScrollVelocityTracker();
    expect(measure(scrollEvent(window), 1000)).toBeNull();
    expect(measure({ target: null } as unknown as Event, 1000)).toBeNull();
  });
});
