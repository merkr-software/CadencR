// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAnimations } from "@/test/fake-animations";
import { RowHeights } from "./row-range";
import { TailGlide } from "./tail-glide";

const VIEWPORT = 600;

let animations: FakeAnimations;

function stream() {
  const [scroller, content, rowsClip, list, footer] = Array.from({ length: 5 }, () =>
    document.createElement("div"),
  );
  document.body.appendChild(scroller);
  scroller.appendChild(content);
  content.append(rowsClip, footer);
  rowsClip.appendChild(list);
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => VIEWPORT });
  const offset = (): number => animations.translateY(list);
  const glide = new TailGlide({ scroller, content, rowsClip, list, footer });
  return { scroller, content, rowsClip, list, offset, glide };
}

describe("TailGlide", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    animations = new FakeAnimations(() => performance.now());
    animations.install();
    vi.stubGlobal("devicePixelRatio", 2);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("holds the rows where they were, then glides them up to their new place", () => {
    const { rowsClip, list, offset, glide } = stream();

    expect(glide.absorb(32)).toBe(true);
    // Same frame as the pin: nothing has visibly moved yet, and the new line
    // is clipped at the footer's edge instead of drawn over the timer.
    expect(offset()).toBe(32);
    expect(rowsClip.style.overflowY).toBe("clip");

    const seen: number[] = [];
    for (let frame = 0; frame < 25; frame += 1) {
      vi.advanceTimersByTime(16);
      seen.push(offset());
    }
    // Monotonic: the rows only ever move up, never past where they rest.
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeLessThanOrEqual(seen[i - 1]);
    // Nothing is left on the rows once settled: no layer, no clip.
    expect(animations.of(list)).toEqual([]);
    expect(rowsClip.style.overflowY).toBe("");
  });

  it("runs without a frame loop: the compositor plays the whole glide", () => {
    const frame = vi.spyOn(window, "requestAnimationFrame");
    const { list, glide } = stream();
    glide.absorb(32);
    expect(frame).not.toHaveBeenCalled();
    expect(animations.of(list)).toHaveLength(1);
  });

  it("shows the whole glide when the frame it starts in is a long one", () => {
    const { offset, glide } = stream();
    let frame = 1_000;
    animations = new FakeAnimations(() => frame);
    animations.install();
    vi.spyOn(performance, "now").mockReturnValue(frame + 40);
    glide.absorb(32);
    expect(offset()).toBe(32);
    frame += 40;
    expect(offset()).toBe(32);
    frame += 48;
    expect(offset()).toBeLessThan(32);
  });

  it("shows the whole new line when it comes in a long frame, a glide already under way", () => {
    const { offset, glide } = stream();
    let frame = 1_000;
    animations = new FakeAnimations(() => frame);
    animations.install();
    const now = vi.spyOn(performance, "now").mockReturnValue(frame);
    glide.absorb(32);
    // The frame of the next line begins at 1080 and is painted 40ms later, when
    // the glide on screen has gone on to 1120.
    frame = 1_120;
    const shown = offset();
    frame = 1_080;
    now.mockReturnValue(1_120);
    glide.absorb(32);
    frame = 1_120;
    expect(offset()).toBeCloseTo(shown + 32, 0);
  });

  it("carries a new line into a glide already under way instead of restarting it", () => {
    const { list, offset, glide } = stream();
    glide.absorb(32);
    vi.advanceTimersByTime(40);
    const before = offset();
    vi.advanceTimersByTime(8);
    const midway = offset();
    expect(midway).toBeLessThan(before);

    glide.absorb(32);
    expect(offset()).toBeCloseTo(midway + 32, 0);
    // One animation, not one per line.
    expect(animations.of(list)).toHaveLength(1);
    // It goes on at the speed it had: from rest it would barely move in 8ms.
    vi.advanceTimersByTime(8);
    expect(midway + 32 - offset()).toBeGreaterThanOrEqual(before - midway);
  });

  it("snaps a jump too large to be streaming", () => {
    const { list, rowsClip, glide } = stream();
    glide.absorb(20);

    expect(glide.absorb(VIEWPORT / 2 + 1)).toBe(false);
    expect(animations.of(list)).toEqual([]);
    expect(rowsClip.style.overflowY).toBe("");
  });

  it("starts nothing in a hidden workspace", () => {
    const { list, scroller, glide } = stream();
    scroller.style.visibility = "hidden";
    expect(glide.absorb(32)).toBe(false);
    expect(animations.of(list)).toEqual([]);
  });

  it("hands back the offset on screen when released", () => {
    const { list, rowsClip, offset, glide } = stream();
    glide.absorb(40);
    vi.advanceTimersByTime(60);
    const shown = offset();
    expect(shown).toBeGreaterThan(5);

    expect(glide.release()).toBe(shown);
    expect(animations.of(list)).toEqual([]);
    expect(rowsClip.style.overflowY).toBe("");
    expect(glide.release()).toBe(0);
  });

  it("is over after a long time without a frame (a hidden window)", () => {
    const { offset, glide } = stream();
    glide.absorb(40);
    // The clock went on, the timer that takes the animation away is still due.
    const later = performance.now() + 5_000;
    vi.spyOn(performance, "now").mockReturnValue(later);
    expect(offset()).toBe(0);
    glide.absorb(10);
    expect(offset()).toBe(10);
  });

  describe("follow", () => {
    const keys = (...names: string[]) => names.map((key) => ({ key }));
    const heights = new RowHeights<{ key: string }>(() => 100);
    afterEach(() => heights.clear());

    it("glides over what the live tail grew by, a new row and its spacing included", () => {
      const { offset, glide } = stream();
      glide.follow(keys("a", "b", "c", "d"), heights, true);
      expect(offset()).toBe(0);
      heights.set("d", 124);
      heights.set("e", 30);
      glide.follow(keys("a", "b", "c", "d", "e"), heights, true);
      expect(offset()).toBe(54);
    });

    it("leaves the rows of a short conversation where they are, until it fills the view", () => {
      const { scroller, content, offset, glide } = stream();
      let bottom = 400;
      const box = (value: () => number) => () => ({ bottom: value() }) as DOMRect;
      scroller.getBoundingClientRect = box(() => VIEWPORT);
      content.getBoundingClientRect = box(() => bottom);
      const grow = (height: number, reached: number) => {
        heights.set("d", height);
        bottom = reached;
        glide.follow(keys("a", "b", "c", "d"), heights, true);
      };
      grow(100, 400);

      grow(130, 430);
      expect(offset()).toBe(0);

      // The last 170px of room are filled, then the rows do move up by 20.
      grow(320, VIEWPORT);
      expect(offset()).toBe(20);
    });

    it("sees no growth in a row that only changed key, nor in history landing above", () => {
      const { offset, glide } = stream();
      glide.follow(keys("a", "b", "c", "live"), heights, true);
      glide.follow(keys("older", "a", "b", "c", "saved"), heights, true);
      expect(offset()).toBe(0);
    });

    it("stays still for rows settling while no agent writes", () => {
      const { offset, glide } = stream();
      glide.follow(keys("a", "b", "c", "d"), heights, false);
      heights.set("d", 300);
      glide.follow(keys("a", "b", "c", "d"), heights, false);
      expect(offset()).toBe(0);
    });
  });
});
