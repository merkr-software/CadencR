import { describe, expect, it } from "vitest";
import type { AccountQuota, QuotaWindow } from "@/api/generated";
import { describeQuotaWindow } from "./quota-model";
import { quotaPace } from "./quota-pace";

const HOUR = 3600;
const DAY = 24 * HOUR;
/** On the hour, so that the rounded projections can be written plainly. */
const NOW = 500_000 * HOUR;

/** A weekly limit, half of its time gone. */
function weekly(used: number | null, fields: Partial<QuotaWindow> = {}): QuotaWindow {
  const resets_at = NOW + 3.5 * DAY;
  return { id: "weekly", duration_minutes: 7 * 24 * 60, used_percent: used, resets_at, ...fields };
}

/** A 5-hour limit read `gone` hours after it started. */
const session = (used: number, gone: number) =>
  weekly(used, { duration_minutes: 300, resets_at: NOW + (5 - gone) * HOUR });

function pace(
  window: QuotaWindow,
  account: Partial<AccountQuota> = {},
  now = NOW,
  error: string | null = null,
) {
  const quota = { provider: "p", read_at: NOW, snapshot: { windows: [window] }, ...account };
  return quotaPace(describeQuotaWindow(window, now), { quota, error, now });
}

describe("quotaPace", () => {
  it("compares what is used with the time gone", () => {
    expect(pace(weekly(70))).toMatchObject({ state: "fast", steadyLeftPercent: 50, gapPoints: 20 });
    expect(pace(weekly(50))).toMatchObject({ state: "steady", gapPoints: 0 });
    expect(pace(weekly(20))).toMatchObject({ state: "slow", steadyLeftPercent: 50, gapPoints: 30 });
    expect(pace(weekly(0))).toMatchObject({ state: "slow", gapPoints: 50 });
  });

  it("tolerates five points on either side", () => {
    const states = [44.9, 45, 55, 55.1].map((used) => pace(weekly(used))?.state);
    expect(states).toEqual(["slow", "steady", "steady", "fast"]);
  });

  it("counts as steady a limit that would still run out a little early", () => {
    // 25% used at 20% of the week: empty 1.4 days early at that pace, so its text can't promise it lasts.
    const window = weekly(25, { resets_at: NOW + 0.8 * 7 * DAY });
    expect(pace(window)).toMatchObject({ state: "steady", gapPoints: 5, emptyAt: null });
  });

  it("projects when a limit used too fast runs out, before its reset", () => {
    // 70% in 3.5 days: the other 30% goes in 1.5 days.
    expect(pace(weekly(70))?.emptyAt).toBe(NOW + 1.5 * DAY);
    expect(pace(session(80, 2))?.emptyAt).toBe(NOW + HOUR / 2);
    expect(pace(weekly(50))?.emptyAt).toBeNull();
    expect(pace(weekly(20))?.emptyAt).toBeNull();
  });

  it("is no more precise than an estimate can be", () => {
    // 60% in 84 hours: 56 hours left. 61%: 53.7.
    expect(pace(weekly(61))?.emptyAt).toBe(NOW + 54 * HOUR);
    // 70% in 2 hours: 51.4 minutes left.
    expect(pace(session(70, 2))?.emptyAt).toBe(NOW + 50 * 60);
  });

  it("gets more precise as the moment nears, rather than drop it", () => {
    // 99% used 40 hours into the week, read at 5 past: 24 minutes left, which the hour would hide.
    const now = NOW + 5 * 60;
    const window = weekly(99, { resets_at: now + 128 * HOUR });
    expect(pace(window, { read_at: now }, now)?.emptyAt).toBe(NOW + 30 * 60);
  });

  it("never projects the reset itself or later", () => {
    // 30 minutes, read 10 minutes before the reset: rounds to it.
    const window = weekly(72.5, { duration_minutes: 30, resets_at: NOW + 599 });
    expect(pace(window)).toMatchObject({ state: "fast", emptyAt: null });
    expect(pace(weekly(80, { duration_minutes: 30, resets_at: NOW + 599 }))?.emptyAt).toBe(
      NOW + 5 * 60,
    );
  });

  it("measures the time gone when the figures were read, not when they are shown", () => {
    const window = session(47, 2);
    expect(pace(window, {}, NOW + 14 * 60)).toEqual(pace(window));
  });

  it("projects no moment that rounds to one already passed", () => {
    const window = session(97, 4);
    expect(pace(window)?.emptyAt).toBe(NOW + 5 * 60);
    expect(pace(window, {}, NOW + 6 * 60)).toMatchObject({ state: "fast", emptyAt: null });
  });

  it.each([
    ["the length is unknown", weekly(70, { duration_minutes: null })],
    ["the length is zero", weekly(70, { duration_minutes: 0 })],
    ["the reset is unknown", weekly(70, { resets_at: null })],
    ["the share used is unknown", weekly(null)],
    ["the limit is reached", weekly(99, { reached: true })],
    ["nothing is left, though not said to be reached", weekly(100)],
    ["the period has just started", session(20, 0.2)],
    ["the reset is further than the period is long", weekly(70, { resets_at: NOW + 8 * DAY })],
    ["the period has reset since", weekly(70, { resets_at: NOW - 60 })],
  ])("says nothing when %s", (_, window) => {
    expect(pace(window)).toBeNull();
  });

  it("starts once five percent of the period has gone", () => {
    expect(pace(session(20, 0.25))?.state).toBe("fast");
  });

  it("says nothing of figures too old, failed or undated", () => {
    expect(pace(weekly(70), {}, NOW + 16 * 60)).toBeNull();
    expect(pace(weekly(70), { error: "offline" })).toBeNull();
    expect(pace(weekly(70), {}, NOW, "service unreachable")).toBeNull();
    expect(pace(weekly(70), { read_at: null })).toBeNull();
  });

  it("says nothing of figures read after the reset, on a device whose clock is behind", () => {
    const window = weekly(70, { resets_at: NOW - 60 });
    expect(pace(window, {}, NOW - 120)).toBeNull();
  });
});
