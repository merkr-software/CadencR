import { describe, expect, it } from "vitest";
import { EndFollow } from "./end-follow";

/** Follows the end through `distances`; whether it still does after each. */
function follow(distances: number[], overflow = 5000): boolean[] {
  const end = new EndFollow();
  return distances.map((distanceToEnd) => {
    end.following = end.judge({ distanceToEnd, overflow });
    return end.following;
  });
}

describe("EndFollow", () => {
  it("leaves the end once the view moves away from it", () => {
    expect(follow([0, 3, 5])).toEqual([true, true, false]);
  });

  it("stays away while the view stops near the end", () => {
    expect(follow([20, 20, 20])).toEqual([false, false, false]);
  });

  it("comes back when the view heads for the end and gets near", () => {
    expect(follow([400, 90, 57, 56])).toEqual([false, false, false, true]);
  });

  it("leaves it, and comes back, however small the steps", () => {
    const steps = (from: number, to: number): number[] =>
      Array.from({ length: 100 }, (_, index) => from + ((to - from) * (index + 1)) / 100);
    expect(follow(steps(0, 40)).at(-1)).toBe(false);
    expect(follow([80, ...steps(80, 40)]).at(-1)).toBe(true);
  });

  it("does not come back because what is before the end got shorter", () => {
    const end = new EndFollow();
    const at = (distanceToEnd: number): boolean => {
      end.following = end.judge({ distanceToEnd, overflow: 5000 });
      return end.following;
    };
    at(400);
    end.changed(-370);
    expect(at(30)).toBe(false);
    expect(at(29)).toBe(false);
    expect(at(20)).toBe(true);
  });

  it("does not take a finger settling for the way back", () => {
    expect(follow([40, 37])).toEqual([false, false]);
  });

  it("comes back at the end itself, whatever the way there", () => {
    expect(follow([8, 0.4])).toEqual([false, true]);
  });

  it("does not leave a transcript that overflows by its blank end alone", () => {
    expect(follow([0, 30], 40)).toEqual([true, true]);
    expect(follow([0, 30], 41)).toEqual([true, false]);
  });

  it("counts a taller blank end as the end", () => {
    const end = new EndFollow();
    end.gap = 76;
    const at = (distanceToEnd: number, overflow = 5000): boolean => {
      end.following = end.judge({ distanceToEnd, overflow });
      return end.following;
    };
    expect(at(30, 76)).toBe(true);
    expect([at(400), at(93), at(92)]).toEqual([false, false, true]);
  });

  it("knows the view is on its way back until it is there", () => {
    const end = new EndFollow();
    const at = (distanceToEnd: number): boolean => {
      end.following = end.judge({ distanceToEnd, overflow: 5000 });
      return end.returning;
    };
    expect([at(400), at(30), at(0)]).toEqual([false, true, false]);
  });
});
