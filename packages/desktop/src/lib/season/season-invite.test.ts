// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { holidaySeasonId, markSeasonOffered, seasonToOffer } from "./season-invite";

const remote = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/remote/device-token", () => ({ isBrowserRemote: () => remote.value }));

const DECEMBER_12 = new Date(2026, 11, 12, 10);

describe("holidaySeasonId", () => {
  it("names a December day after its own year", () => {
    expect(holidaySeasonId(new Date(2026, 11, 1))).toBe("2026");
    expect(holidaySeasonId(new Date(2026, 11, 31, 23, 59))).toBe("2026");
  });

  it("keeps early January in the season that started the December before", () => {
    expect(holidaySeasonId(new Date(2027, 0, 1))).toBe("2026");
    expect(holidaySeasonId(new Date(2027, 0, 6, 22))).toBe("2026");
  });

  it("is out of season from January 7th to November 30th", () => {
    expect(holidaySeasonId(new Date(2027, 0, 7))).toBeNull();
    expect(holidaySeasonId(new Date(2027, 6, 14))).toBeNull();
    expect(holidaySeasonId(new Date(2026, 10, 30, 23, 59))).toBeNull();
  });
});

describe("seasonToOffer", () => {
  afterEach(() => {
    localStorage.clear();
    remote.value = false;
  });

  it("offers the current season once, and asks again the next December", () => {
    expect(seasonToOffer(DECEMBER_12)).toBe("2026");
    markSeasonOffered("2026");
    expect(seasonToOffer(DECEMBER_12)).toBeNull();
    expect(seasonToOffer(new Date(2027, 11, 2))).toBe("2027");
  });

  it("offers nothing out of season", () => {
    expect(seasonToOffer(new Date(2027, 2, 10))).toBeNull();
  });

  it("offers nothing in a remote browser", () => {
    remote.value = true;
    expect(seasonToOffer(DECEMBER_12)).toBeNull();
  });
});
