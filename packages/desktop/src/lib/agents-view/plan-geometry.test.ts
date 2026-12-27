import { describe, expect, it } from "vitest";
import { computeStrip } from "./pane-geometry";
import { computePlan } from "./plan-geometry";

function plan(count: number, area = { width: 900, height: 700 }) {
  const strip = computeStrip({
    ids: Array.from({ length: count }, (_, index) => index + 1),
    width: 1250,
    height: 800,
    layout: "grid",
    columns: 3,
    leadId: null,
    widths: {},
    splits: {},
  });
  return computePlan(strip, area);
}

describe("computePlan", () => {
  it("keeps the places of the strip, all in the area", () => {
    const { cards, next, onScreen, beyond } = plan(6);
    expect({ onScreen, beyond }).toEqual({ onScreen: 6, beyond: 0 });
    const [first, second, third] = cards;
    expect(second.left).toBe(first.left);
    expect(second.top).toBeGreaterThan(first.top + first.height);
    expect(third.left).toBeGreaterThan(first.left + first.width);
    expect(next.left + next.width).toBeLessThanOrEqual(900);
    for (const card of cards) expect(card.top + card.height).toBeLessThanOrEqual(700);
  });

  it("frames what is on screen, and counts what comes by scrolling", () => {
    const { cards, screen, onScreen, beyond } = plan(10);
    expect({ onScreen, beyond }).toEqual({ onScreen: 6, beyond: 4 });
    const right = screen.left + screen.width;
    expect(cards.filter((card) => card.left + card.width <= right)).toHaveLength(6);
  });

  it("stops shrinking when many agents would be too small to read, and scrolls", () => {
    const { cards, width } = plan(60);
    expect(width).toBeGreaterThan(900);
    expect(cards[0].width).toBeGreaterThan(130);
  });

  it("puts everything on whole pixels", () => {
    const { cards, screen, next } = plan(7, { width: 777, height: 555 });
    for (const box of [...cards, screen, next]) {
      for (const value of [box.left, box.top, box.width, box.height]) {
        expect(Number.isInteger(value)).toBe(true);
      }
    }
  });
});
