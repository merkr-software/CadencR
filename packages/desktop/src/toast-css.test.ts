// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * jsdom doesn't run Sonner's animations, so this compares the selectors: a
 * toast in the sidebar must never slide down over the footer, and Sonner's
 * stylesheet, injected after ours, wins every tie.
 */
const ours = readFileSync(join(import.meta.dirname, "toast.css"), "utf8");
const sonner = readFileSync(
  createRequire(import.meta.url).resolve("sonner/dist/styles.css"),
  "utf8",
);

interface Rule {
  selector: string;
  body: string;
}

function rulesOf(css: string): Rule[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
    ([, selectors, body]) =>
      selectors.split(",").map((selector) => ({ selector: selector.trim(), body })),
  );
}

/** Only attribute selectors are compared, and `:not()` counts as its argument. */
const attributes = (selector: string): number => selector.match(/\[/g)?.length ?? 0;

const STATES = ["true", "false"].flatMap((expanded) =>
  ["true", "false"].flatMap((front) =>
    ["true", "false"].map((styled) => ({ expanded, front, styled })),
  ),
);

/** The `property` that applies to a sidebar toast in this state, with the cascade of both sheets. */
function applied(property: string, state: Record<string, string>): string | undefined {
  const toaster = document.createElement("ol");
  toaster.setAttribute("data-sonner-toaster", "");
  const toast = toaster.appendChild(document.createElement("li"));
  toast.setAttribute("data-sonner-toast", "");
  for (const [name, value] of Object.entries({ "y-position": "bottom", ...state })) {
    toast.setAttribute(`data-${name}`, value);
  }
  const declaration = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`);
  let winner: { rank: number; value: string } | undefined;
  for (const { selector, body } of [...rulesOf(ours), ...rulesOf(sonner)]) {
    const value = body.match(declaration)?.[1].trim();
    if (!value || !selector.includes("[data-sonner-toast]") || !toast.matches(selector)) continue;
    const rank = attributes(selector);
    if (!winner || rank >= winner.rank) winner = { rank, value };
  }
  return winner?.value;
}

describe("sidebar toast CSS", () => {
  it.each(STATES)("enters and leaves through the left edge %o", (state) => {
    const entering = applied("--y", { ...state, mounted: "false", removed: "false" });
    const leaving = applied("--y", {
      ...state,
      mounted: "true",
      removed: "true",
      "swipe-out": "false",
    });
    expect(entering).toBe("translateX(calc(-100% - 16px))");
    expect(leaving).toMatch(/translateX\(calc\(-100% - 16px\)\)$/);
    expect(leaving?.includes("--offset")).toBe(state.expanded === "true");
  });

  it("settles in place once mounted", () => {
    const state = { front: "true", expanded: "false", mounted: "true", removed: "false" };
    expect(applied("--y", state)).toMatch(/^translateY\(0(px)?\)$/);
  });

  it("lets an expanded toast grow with its content", () => {
    expect(applied("height", { mounted: "true", expanded: "true", front: "true" })).toBe("auto");
  });
});
