import { describe, expect, it } from "vitest";

import { readCssRules } from "@/test/css-rules";

import { STREAM_DISSOLVE_PROPS, STREAM_FADE_PX } from "./stream-fade";

/**
 * Neither happy-dom nor jsdom paints, so this pins what makes the veil render
 * the same pixels as the mask: the same stops, complemented, over the same
 * strip, and only where the page under the strip is one opaque color: the root
 * pane of the CadencR pair, when it is not drawn as a card.
 */
function custom(name: string): string {
  const value = (STREAM_DISSOLVE_PROPS.style as Record<string, unknown>)[name];
  if (typeof value !== "string") throw new Error(`${name} is not set`);
  return value;
}

describe("stream dissolve", () => {
  it("veils the strip with the complement of what the mask keeps, at the same heights", () => {
    const mask = [
      ...custom("--stream-dissolve-mask").matchAll(
        /rgba\(0, 0, 0, ([\d.]+)\) calc\(100% - (\d+)px \* var\(--stream-dissolve-scale, 1\)\)/g,
      ),
    ].map(([, shown, fromBottom]) => [Number(fromBottom), Number(shown)]);
    const veil = [
      ...custom("--stream-dissolve-veil").matchAll(
        /color-mix\(in srgb, var\(--background\) (\d+)%, transparent\) (\d+)px/g,
      ),
    ].map(([, covered, fromTop]) => [STREAM_FADE_PX - Number(fromTop), 1 - Number(covered) / 100]);

    expect(mask).toEqual([
      [32, 1],
      [18, 0.55],
      [7, 0.16],
      [0, 0],
    ]);
    expect(veil).toHaveLength(mask.length);
    veil.forEach(([fromBottom, shown], index) => {
      expect(fromBottom).toBe(mask[index][0]);
      expect(shown).toBeCloseTo(mask[index][1], 6);
    });
    expect(custom("--stream-dissolve-height")).toBe(`${STREAM_FADE_PX}px`);
  });

  it("masks by default and veils only the CadencR pair's ground root pane", () => {
    expect(STREAM_DISSOLVE_PROPS).toHaveProperty("data-stream-dissolve");
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    expect(rules[0].selector).toBe("[data-stream-dissolve]");
    expect(rules[0].body).toContain(
      "mask-image: var(--stream-dissolve-mask), linear-gradient(#000, #000);",
    );
    // A card, the root pane's included, is painted `--pane-bg`: it keeps the mask.
    const scope =
      ':root:is(:not([data-theme]), [data-theme="cadencr-dark"], [data-theme="cadencr-light"]) [data-pane-frame="root"] [data-stream-dissolve]';
    const veiled = rules.slice(1);
    expect(veiled.map(({ selector }) => selector)).toEqual([
      scope,
      `${scope}::after`,
      `${scope}::before`,
    ]);
    expect(veiled[0].body).toContain("mask-image: none;");
    expect(veiled[1].body).toContain("height: var(--stream-dissolve-height);");
    expect(veiled[1].body).toContain("background-image: var(--stream-dissolve-veil);");
    expect(veiled[1].body).toContain("pointer-events: none;");
  });

  it("fades the top edge by `--stream-top-fade`, veiled with the complement of the mask", () => {
    const mask = [
      ...custom("--stream-dissolve-mask").matchAll(
        /rgba\(0, 0, 0, ([\d.]+)\) calc\(var\(--stream-top-fade, 0px\) \* ([\d.]+)\)/g,
      ),
    ].map(([, shown, fromTop]) => [Number(fromTop), Number(shown)]);
    const veil = [
      ...custom("--stream-top-fade-veil").matchAll(
        /color-mix\(in srgb, var\(--background\) (\d+)%, transparent\) ([\d.]+)%/g,
      ),
    ].map(([, covered, fromTop]) => [Number(fromTop) / 100, 1 - Number(covered) / 100]);

    // Unset (an embedded card), every stop sits at 0: no fade.
    expect(mask).toEqual([
      [0, 0],
      [0.45, 0.55],
      [1, 1],
    ]);
    expect(veil).toHaveLength(mask.length);
    veil.forEach(([fromTop, shown], index) => {
      expect(fromTop).toBeCloseTo(mask[index][0], 6);
      expect(shown).toBeCloseTo(mask[index][1], 6);
    });
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    expect(rules[3].body).toContain("height: var(--stream-top-fade, 0px);");
    expect(rules[3].body).toContain("background-image: var(--stream-top-fade-veil);");
    expect(rules[3].body).toContain("right: var(--stream-dissolve-keep, 0px);");
  });

  it("leaves the scrollbar's strip at the right edge out of both the mask and the veil", () => {
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    // The opaque second mask layer covers exactly the kept strip, on the right.
    expect(rules[0].body).toMatch(
      /mask-size:\s*100% 100%,\s*var\(--stream-dissolve-keep, 0px\) 100%;/,
    );
    expect(rules[0].body).toMatch(/mask-position:\s*0 0,\s*100% 0;/);
    expect(rules[0].body).toContain("mask-repeat: no-repeat;");
    // The veil stops where the kept strip begins.
    expect(rules[2].body).toContain("right: var(--stream-dissolve-keep, 0px);");
  });
});
