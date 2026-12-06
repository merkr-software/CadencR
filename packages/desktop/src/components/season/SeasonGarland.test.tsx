import { afterEach, describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SeasonGarland } from "./SeasonGarland";

function setHostWidth(width: number): void {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
}

describe("SeasonGarland", () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  it("draws nothing until the host has a width", () => {
    setHostWidth(0);
    const { container } = render(<SeasonGarland />);

    expect(container.querySelector("svg")).toBeNull();
  });

  it("draws the pine garland and the string of lights once measured", () => {
    setHostWidth(900);
    const { container } = render(<SeasonGarland />);

    expect(container.querySelector(".season-pine")).not.toBeNull();
    expect(container.querySelector(".season-lights")).not.toBeNull();
    expect(container.querySelectorAll(".season-bow-knot").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".season-bauble").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".season-bulb-lit").length).toBeGreaterThan(10);
  });

  it("draws a slim trim: the design is shrunk into a short strip", () => {
    setHostWidth(900);
    const { container } = render(<SeasonGarland />);

    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("width", "900");
    expect(Number(svg?.getAttribute("height"))).toBeLessThanOrEqual(36);
    const [, , viewWidth] = (svg?.getAttribute("viewBox") ?? "").split(" ").map(Number);
    // Laid out over a wider design width, then scaled down to fit.
    expect(viewWidth).toBeGreaterThan(1400);
  });

  it("is decorative: hidden from assistive tech", () => {
    setHostWidth(900);
    const { container } = render(<SeasonGarland />);

    expect(container.querySelector(".season-garland")).toHaveAttribute("aria-hidden", "true");
  });

  it("gives each bulb a twinkle pattern and phase for the CSS to animate", () => {
    setHostWidth(900);
    const { container } = render(<SeasonGarland />);

    const bulbs = [...container.querySelectorAll<SVGGElement>(".season-bulb-lit")];
    expect(bulbs.length).toBeGreaterThan(0);
    for (const bulb of bulbs) {
      expect(["0", "1", "2"]).toContain(bulb.getAttribute("data-pattern"));
      expect(bulb.style.animationDelay).toMatch(/^-\d/);
    }
  });

  it("keeps gradient ids unique when two garlands are on the page", () => {
    setHostWidth(900);
    const { container } = render(
      <>
        <SeasonGarland />
        <SeasonGarland />
      </>,
    );

    const ids = [...container.querySelectorAll("radialGradient")].map((g) => g.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
