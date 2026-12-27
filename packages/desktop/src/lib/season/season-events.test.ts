// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { seasonEventAt, seasonOccurrence, useSeasonEvent } from "./season-events";

const WINTER = { id: "winter", start: { month: 12, day: 1 }, end: { month: 1, day: 6 } };

describe("seasonOccurrence", () => {
  it("includes the first and the last day", () => {
    expect(seasonOccurrence(TEST_SEASON_EVENT, new Date(2027, 9, 20))).toBe("harvest-2027");
    expect(seasonOccurrence(TEST_SEASON_EVENT, new Date(2027, 10, 2, 23, 59))).toBe("harvest-2027");
    expect(seasonOccurrence(TEST_SEASON_EVENT, new Date(2027, 9, 19, 23, 59))).toBeNull();
    expect(seasonOccurrence(TEST_SEASON_EVENT, new Date(2027, 10, 3))).toBeNull();
  });

  it("names an event across New Year after the year it started in", () => {
    expect(seasonOccurrence(WINTER, new Date(2027, 11, 31))).toBe("winter-2027");
    expect(seasonOccurrence(WINTER, new Date(2028, 0, 6, 22))).toBe("winter-2027");
    expect(seasonOccurrence(WINTER, new Date(2028, 0, 7))).toBeNull();
    expect(seasonOccurrence(WINTER, new Date(2028, 10, 30, 23, 59))).toBeNull();
  });
});

describe("seasonEventAt", () => {
  it("finds the event of the day, the first one when two overlap", () => {
    const other = { ...TEST_SEASON_EVENT, id: "other", end: { month: 11, day: 30 } };
    const events = [TEST_SEASON_EVENT, other];
    expect(seasonEventAt(new Date(2027, 9, 31), events)).toBe(TEST_SEASON_EVENT);
    expect(seasonEventAt(new Date(2027, 10, 15), events)).toBe(other);
    expect(seasonEventAt(new Date(2027, 5, 1), events)).toBeNull();
  });
});

describe("useSeasonEvent", () => {
  afterEach(() => vi.useRealTimers());

  it("follows the calendar in an app left open, and stops once unmounted", () => {
    vi.useFakeTimers({ now: new Date(2027, 9, 19, 23, 59, 30) });
    const events = [TEST_SEASON_EVENT];
    const { result, unmount } = renderHook(() => useSeasonEvent(events));
    expect(result.current).toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).toBe(TEST_SEASON_EVENT);

    vi.setSystemTime(new Date(2027, 10, 2, 23, 59, 30));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).toBeNull();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs no timer without any event", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSeasonEvent([]));
    expect(result.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
