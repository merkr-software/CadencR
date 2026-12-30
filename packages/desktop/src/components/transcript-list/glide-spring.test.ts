import { describe, expect, it } from "vitest";
import { translateYAt } from "@/test/fake-animations";
import { AT_REST, glideKeyframes, snapToPixel, springAt, type Spring } from "./glide-spring";

/** What the keyframes show at `ms`. */
function played(spring: Spring, pixelRatio: number): (ms: number) => number {
  const { keyframes, duration } = glideKeyframes(spring, pixelRatio);
  return (ms) => (ms >= duration ? 0 : translateYAt(keyframes, ms / duration));
}

const LINE: Spring = { offset: 28, velocity: 0 };
/** A second line, come while the first was still gliding. */
const KICKED: Spring = { offset: 28 + springAt(LINE, 60).offset, velocity: -210 };
/** The tallest growth that glides, in a tall window. */
const TALL: Spring = { offset: 600, velocity: -900 };

describe("springAt", () => {
  it("does not depend on how the time is cut into frames", () => {
    let stepped = LINE;
    for (let frame = 0; frame < 12; frame += 1) stepped = springAt(stepped, 1000 / 120);
    const whole = springAt(LINE, 100);
    expect(stepped.offset).toBeCloseTo(whole.offset, 9);
    expect(stepped.velocity).toBeCloseTo(whole.velocity, 7);
  });

  it("only ever moves the rows up, and comes to rest", () => {
    for (const spring of [LINE, KICKED, TALL]) {
      let last = spring.offset;
      for (let ms = 1; ms < 600; ms += 1) {
        const { offset } = springAt(spring, ms);
        expect(offset).toBeLessThanOrEqual(last);
        last = offset;
      }
      expect(springAt(spring, 600)).toEqual(AT_REST);
    }
  });
});

describe("glideKeyframes", () => {
  it.each([1, 2, 3, 1.25])("stays within half a device pixel of the spring at %sx", (ratio) => {
    for (const spring of [LINE, KICKED, TALL]) {
      const at = played(spring, ratio);
      let farthest = 0;
      for (let ms = 0; ms < 600; ms += 0.37) {
        const { offset } = springAt(spring, ms);
        // At rest is where the last fraction of a pixel is dropped.
        if (offset > 0) farthest = Math.max(farthest, Math.abs(at(ms) - offset) * ratio);
        else expect(at(ms)).toBeLessThanOrEqual(1);
      }
      expect(farthest).toBeLessThan(0.55);
    }
  });

  it("holds the rows on whole device pixels, where their text stays sharp", () => {
    const at = played(KICKED, 2);
    for (let ms = 0; ms < 400; ms += 0.37) expect(at(ms)).toBeCloseTo(snapToPixel(at(ms), 2), 9);
  });

  it("ends with the rows held in their place, for its end not to come first", () => {
    const { keyframes, duration, settledAt } = glideKeyframes(LINE, 2);
    // Chromium wakes the main thread on every vsync of the last 40ms.
    expect(duration - settledAt).toBeGreaterThan(50);
    expect(springAt(LINE, settledAt)).toEqual(AT_REST);
    expect(keyframes.transform.slice(-2)).toEqual(["translateY(0px)", "translateY(0px)"]);
    expect(keyframes.offset.at(-1)).toBe(1);
    expect(keyframes.offset).toEqual([...keyframes.offset].sort((a, b) => a - b));
  });
});
