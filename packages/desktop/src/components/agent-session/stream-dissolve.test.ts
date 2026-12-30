import { describe, expect, it } from "vitest";

import { readCssRules } from "@/test/css-rules";

import { STREAM_DISSOLVE_PROPS, STREAM_FADE_PX } from "./stream-fade";

/**
 * Neither happy-dom nor jsdom paints, so this pins what makes the veil render
 * the same pixels as the mask: the same stops, complemented, over the same
 * strip, and only where the page under the strip is one opaque color
 * (`data-opaque-ground`): the root pane, when it is not drawn as a card.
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

  it("masks by default and veils only the root pane of a theme with an opaque ground", () => {
    expect(STREAM_DISSOLVE_PROPS).toHaveProperty("data-stream-dissolve");
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    expect(rules[0].selector).toBe("[data-stream-dissolve]");
    expect(rules[0].body).toContain(
      "mask-image: var(--stream-dissolve-mask), linear-gradient(#000, #000);",
    );
    // A card, the root pane's included, is painted `--pane-bg`: it keeps the mask.
    const scope = ':root[data-opaque-ground] [data-pane-frame="root"] [data-stream-dissolve]';
    const veiled = rules.slice(1, 4);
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
      ...custom("--stream-top-fade-cover").matchAll(/rgba\(0, 0, 0, ([\d.]+)\) ([\d.]+)%/g),
    ].map(([, covered, fromTop]) => [Number(fromTop) / 100, 1 - Number(covered)]);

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
    expect(rules[3].body).toContain("background-color: var(--background);");
    expect(rules[3].body).toContain("mask-image: var(--stream-top-fade-cover);");
    expect(rules[3].body).toContain("right: var(--stream-dissolve-keep, 0px);");
  });

  it("paints the rail chassis' lamplight in the top veil, as the root pane does", () => {
    const pane = readCssRules(new URL("../../theme-chrome.css", import.meta.url)).find(
      ({ selector }) =>
        selector ===
        ':root[data-chassis="rail"]:where(:not([data-shell="phone"])) [data-pane-root]',
    );
    // The pane's ellipse, which the veil restates in units of its own box.
    expect(pane?.body).toContain(
      "radial-gradient(90% 55% at 50% 0%, var(--pane-lamplight), transparent 70%)",
    );
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    expect(rules).toHaveLength(6);
    const lit =
      ':root[data-chassis="rail"][data-opaque-ground]:where(:not([data-shell="phone"])) [data-pane-frame="root"] [data-stream-dissolve]';
    expect(rules[4]).toEqual({ selector: lit, body: "container-type: size;" });
    expect(rules[5].selector).toBe(`${lit}::before`);
    expect(rules[5].body).toMatch(/calc\(90cqw \+ 7px\) calc\(55cqh \+ 82px\)/);
    expect(rules[5].body).toContain("var(--pane-lamplight), transparent 70%");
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
