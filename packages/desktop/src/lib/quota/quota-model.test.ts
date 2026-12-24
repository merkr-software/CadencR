import { describe, expect, it } from "vitest";
import type { AccountQuota, QuotaWindow } from "@/api/generated";
import {
  describeQuotaWindow,
  describeQuotaWindows,
  isQuotaStale,
  nextReset,
  shownWindow,
  tightestWindow,
} from "./quota-model";

const NOW = 1_000_000;

function quotaWindow(fields: Partial<QuotaWindow> = {}): QuotaWindow {
  return { id: "short", duration_minutes: 300, used_percent: 40, resets_at: NOW + 60, ...fields };
}

describe("describeQuotaWindow", () => {
  it("asks for attention from 75% used, more from 90%", () => {
    const level = (used: number) =>
      describeQuotaWindow(quotaWindow({ used_percent: used }), NOW).level;
    expect([74.9, 75, 89.9, 90].map(level)).toEqual(["ok", "warning", "warning", "critical"]);
  });

  it("is reached when the provider says so, whatever its figure", () => {
    const view = describeQuotaWindow(quotaWindow({ used_percent: 99.2, reached: true }), NOW);
    expect(view).toMatchObject({ level: "reached", leftPercent: 0 });
  });

  it("keeps an unreported share unknown, not unused", () => {
    const view = describeQuotaWindow(quotaWindow({ used_percent: null }), NOW);
    expect(view).toMatchObject({ level: null, leftPercent: null, hasReset: false });
  });

  it("forgets the figures of a window that reset since", () => {
    const view = describeQuotaWindow(quotaWindow({ reached: true, resets_at: NOW }), NOW);
    expect(view).toMatchObject({ level: null, leftPercent: null, hasReset: true });
  });
});

describe("tightestWindow", () => {
  const scoped = (id: string, used: number) =>
    quotaWindow({ id, scope: id, model_keys: [id], used_percent: used });
  const tightest = (...windows: QuotaWindow[]) =>
    tightestWindow(describeQuotaWindows({ windows }, NOW))?.window.id;

  it("leaves a model's own limit out when the account has a general one", () => {
    expect(tightest(quotaWindow(), scoped("big", 95))).toBe("short");
    expect(tightest(quotaWindow({ used_percent: null }), scoped("big", 95))).toBeUndefined();
  });

  it("reads the models' limits when the account has no other", () => {
    expect(tightest(scoped("big", 20), scoped("small", 60))).toBe("small");
  });

  it("is null when no figure is known", () => {
    const windows = describeQuotaWindows({ windows: [quotaWindow({ used_percent: null })] }, NOW);
    expect(tightestWindow(windows)).toBeNull();
  });
});

describe("shownWindow", () => {
  const read = (chosen: string | null, ...windows: QuotaWindow[]) => {
    const { shown, blocked } = shownWindow(describeQuotaWindows({ windows }, NOW), chosen);
    return [shown?.window.id, blocked?.window.id];
  };
  const session = quotaWindow({ id: "session", used_percent: 10 });
  const weekly = quotaWindow({ id: "weekly", used_percent: 60 });
  const full = { used_percent: 100, reached: true };

  it("stands on the chosen limit, else on the tightest", () => {
    expect(read("session", session, weekly)).toEqual(["session", undefined]);
    expect(read(null, session, weekly)).toEqual(["weekly", undefined]);
    expect(read("gone", session, weekly)).toEqual(["weekly", undefined]);
  });

  it("keeps the chosen limit while its figure is unknown", () => {
    const reset = quotaWindow({ id: "session", resets_at: NOW - 5 });
    expect(read("session", reset, weekly)).toEqual(["session", undefined]);
  });

  it("tells when another limit on the same models is reached", () => {
    const models = (id: string, scope: string, fields = {}) =>
      quotaWindow({ id, scope, model_keys: [scope], ...fields });
    expect(read("session", session, { ...weekly, ...full })).toEqual(["session", "weekly"]);
    expect(read("session", { ...session, ...full }, { ...weekly, ...full })).toEqual([
      "session",
      undefined,
    ]);
    expect(read("session", session, models("big-weekly", "big", full))).toEqual([
      "session",
      undefined,
    ]);
    const big = models("big-5h", "big");
    expect(read("big-5h", big, models("big-weekly", "big", full))).toEqual([
      "big-5h",
      "big-weekly",
    ]);
    expect(read("big-5h", big, models("small-weekly", "small", full))).toEqual([
      "big-5h",
      undefined,
    ]);
  });
});

describe("freshness", () => {
  const quota = (fields: Partial<AccountQuota>): AccountQuota => ({
    provider: "p",
    snapshot: { windows: [] },
    read_at: NOW,
    ...fields,
  });

  it("goes stale with age or a failed read", () => {
    expect(isQuotaStale(quota({}), NOW + 60)).toBe(false);
    expect(isQuotaStale(quota({}), NOW + 3600)).toBe(true);
    expect(isQuotaStale(quota({ error: "offline" }), NOW)).toBe(true);
    expect(isQuotaStale(quota({ snapshot: null, error: "offline" }), NOW)).toBe(false);
  });

  it("waits for the nearest reset still to come", () => {
    const windows = [NOW - 5, NOW + 900, NOW + 90].map((resets_at, index) =>
      quotaWindow({ id: String(index), resets_at }),
    );
    expect(nextReset({ windows }, NOW)).toBe(NOW + 90);
    expect(nextReset(null, NOW)).toBeNull();
  });
});
