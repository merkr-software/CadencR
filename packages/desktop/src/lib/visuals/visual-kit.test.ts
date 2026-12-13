// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { VISUAL_KIT_CSS } from "./visual-kit";

/** The kit's one-line rules on exactly `selector`. */
function rulesFor(selector: string): string[] {
  return VISUAL_KIT_CSS.split("\n").filter((line) => line.startsWith(`${selector} {`));
}

describe("kit SVG classes", () => {
  it("yield each property to the element's own presentation attribute", () => {
    expect(rulesFor("svg .node:not([fill])")).toEqual([
      "svg .node:not([fill]) { fill: var(--card); }",
    ]);
    expect(rulesFor("svg .node:not([stroke-width])")).toHaveLength(1);
    expect(rulesFor("svg .edge:not([stroke])")).toHaveLength(1);
    expect(rulesFor("svg .node-label:not([font-size])")).toHaveLength(1);
    expect(VISUAL_KIT_CSS).not.toMatch(/^svg \.node \{/m);
  });

  it("fill any accented shape but an edge", () => {
    const selector = "svg :is(rect, circle, ellipse, polygon, path).accent:not(.edge):not([fill])";
    expect(rulesFor(selector)).toEqual([
      `${selector} { fill: color-mix(in oklab, var(--primary) 12%, var(--card)); }`,
    ]);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.innerHTML =
      '<path class="accent"/><path class="edge accent"/><rect class="accent" fill="red"/>';
    document.body.append(svg);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    svg.remove();
  });
});

describe("kit motion", () => {
  it("grows bars with a transform, not their width", () => {
    expect(VISUAL_KIT_CSS).toContain("@keyframes cadencr-grow { from { transform: scaleX(0); } }");
  });

  it("stops under the app's switch as under reduced motion", () => {
    const off = 'html[data-animations="off"] ';
    expect(VISUAL_KIT_CSS).toContain(
      `${off}.reveal, ${off}.reveal-stagger > *, ${off}:is(.progress, .bar-inline)::before { animation: none; }`,
    );
    expect(VISUAL_KIT_CSS).toContain(`${off}.tab-list > button { transition: none; }`);
  });
});

describe("kit tables", () => {
  it("let header cells wrap, so a wide table fits a narrow frame", () => {
    const header = VISUAL_KIT_CSS.slice(VISUAL_KIT_CSS.indexOf("\nth {"));
    expect(header.slice(0, header.indexOf("}"))).not.toContain("nowrap");
  });
});
