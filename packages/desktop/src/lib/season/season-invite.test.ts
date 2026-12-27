// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { markSeasonOffered, seasonToOffer } from "./season-invite";

const remote = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/remote/device-token", () => ({ isBrowserRemote: () => remote.value }));
vi.mock("@/lib/season/season-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./season-events")>();
  return {
    ...actual,
    seasonEventAt: (now: Date) => actual.seasonEventAt(now, [TEST_SEASON_EVENT]),
  };
});

const IN_SEASON = new Date(2027, 9, 31, 10);

describe("seasonToOffer", () => {
  afterEach(() => {
    localStorage.clear();
    remote.value = false;
  });

  it("offers an event once, and asks again the next year", () => {
    expect(seasonToOffer(IN_SEASON)).toEqual({
      event: TEST_SEASON_EVENT,
      occurrence: "harvest-2027",
    });
    markSeasonOffered("harvest-2027");
    expect(seasonToOffer(IN_SEASON)).toBeNull();
    expect(seasonToOffer(new Date(2028, 9, 31))?.occurrence).toBe("harvest-2028");
  });

  it("remembers an event even after another one was offered", () => {
    markSeasonOffered("harvest-2027");
    markSeasonOffered("other-2027");
    expect(seasonToOffer(IN_SEASON)).toBeNull();
  });

  it("offers nothing outside an event", () => {
    expect(seasonToOffer(new Date(2027, 2, 10))).toBeNull();
  });

  it("offers nothing in a remote browser", () => {
    remote.value = true;
    expect(seasonToOffer(IN_SEASON)).toBeNull();
  });
});
