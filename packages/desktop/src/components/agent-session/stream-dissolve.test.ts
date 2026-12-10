import { describe, expect, it } from "vitest";

import { readCssRules } from "@/test/css-rules";

import { STREAM_DISSOLVE_PROPS, STREAM_FADE_PX } from "./stream-fade";

/**
 * Neither happy-dom nor jsdom paints, so this pins what makes the veil render
 * the same pixels as the mask: the same stops, complemented, over the same
 * strip, and only where the page under the strip is one opaque color: the root
 * pane of the CadencR pair.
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
        /rgba\(0, 0, 0, ([\d.]+)\) calc\(100% - (\d+)px\)/g,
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

  it("masks by default and veils only the CadencR pair's root pane", () => {
    expect(STREAM_DISSOLVE_PROPS).toHaveProperty("data-stream-dissolve");
    const rules = readCssRules(new URL("./stream-dissolve.css", import.meta.url));
    expect(rules[0]).toEqual({
      selector: "[data-stream-dissolve]",
      body: "mask-image: var(--stream-dissolve-mask);",
    });
    // A split pane is painted `--pane-bg`, not `--background`: it keeps the mask.
    const scope =
      ':root:is(:not([data-theme]), [data-theme="cadencr-dark"], [data-theme="cadencr-light"]) [data-pane-root] [data-stream-dissolve]';
    const veiled = rules.slice(1);
    expect(veiled.map(({ selector }) => selector)).toEqual([scope, `${scope}::after`]);
    expect(veiled[0].body).toContain("mask-image: none;");
    expect(veiled[1].body).toContain("height: var(--stream-dissolve-height);");
    expect(veiled[1].body).toContain("background-image: var(--stream-dissolve-veil);");
    expect(veiled[1].body).toContain("pointer-events: none;");
  });
});
