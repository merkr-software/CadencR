import { describe, expect, it } from "vitest";
import { readCss, readCssRules } from "@/test/css-rules";

/**
 * The running sweep is a slanted gradient sliding down behind a 1px slit
 * (composer.css). No test DOM paints it, so this pins the geometry that makes
 * it the same reflection as one sliding right: 28% of the track wide, from just
 * left of it to just past its right end.
 */
const url = new URL("./composer.css", import.meta.url);
const rules = readCssRules(url);
const sheet = rules.find(({ selector }) => selector === ".composer-sweep::before")?.body ?? "";
const gradient = sheet.slice(sheet.indexOf("to bottom right"));
const number = (pattern: RegExp, text = sheet): number => {
  const value = pattern.exec(text)?.[1];
  if (value === undefined) throw new Error(`${pattern} not found`);
  return Number(value);
};

/** In track widths: the sheet's, and the gradient's along the slit and down the sheet. */
const width = number(/[; ]width: ([\d.]+)%/) / 100;
const span = 2 * width;

/** Where the reflection's left end is, in track widths, at a vertical position of the sheet. */
function reflectionStart(translatePercent: number): number {
  const start = number(/transparent ([\d.]+)%, var\(--primary\)/) / 100;
  return start * span + width * (translatePercent / 100);
}

describe("composer sweep", () => {
  it("draws a reflection 28% of the track wide", () => {
    expect(sheet).toContain("linear-gradient( to bottom right,");
    const start = number(/transparent ([\d.]+)%, var\(--primary\)/);
    const end = number(/var\(--primary\) [\d.]+%, transparent ([\d.]+)%/);
    expect(((end - start) / 100) * span).toBeCloseTo(0.28, 6);
    expect(number(/var\(--primary\) ([\d.]+)%/, gradient)).toBeCloseTo((start + end) / 2, 6);
  });

  it("crosses the track from end to end, then rests out of it", () => {
    const keyframes = readCss(url).split("@keyframes composer-sweep")[1];
    const [from, to] = [...keyframes.matchAll(/translateY\(calc\((-?[\d.]+)% \+ 0\.5px\)\)/g)].map(
      ([, percent]) => reflectionStart(Number(percent)),
    );
    expect(from).toBeCloseTo(-0.28, 6);
    expect(to).toBeCloseTo(1.008, 6);
    expect(
      [...keyframes.matchAll(/opacity: ([\d.]+);/g)].slice(0, 2).map(([, value]) => value),
    ).toEqual(["0.75", "0.75"]);
  });

  it("rests, faint, in the middle of the track when nothing moves", () => {
    const rest = number(/transform: translateY\(calc\((-?[\d.]+)%/);
    expect(reflectionStart(rest)).toBeCloseTo((1 - 0.28) / 2, 6);
    expect(number(/opacity: ([\d.]+);/)).toBe(0.4);
  });

  it("fades both ends without a mask over a moving layer", () => {
    const track = rules.find(({ selector }) => selector === ".composer-sweep")?.body;
    expect(track).toContain("overflow: clip;");
    expect(track).not.toContain("mask");
    const fades = [
      ...(/mask: linear-gradient\((.*?)\);/.exec(sheet)?.[1] ?? "").matchAll(/([\d.]+)%/g),
    ];
    expect(fades.map(([, percent]) => (Number(percent) / 100) * width)).toEqual([
      expect.closeTo(0.08, 6),
      expect.closeTo(0.92, 6),
      expect.closeTo(1, 6),
    ]);
  });
});
