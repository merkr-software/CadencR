/**
 * What an account's limits mean for the person using it. The figures are the
 * provider's; the one estimate made from them is in `quota-pace.ts`.
 */
import type { AccountQuota, QuotaSnapshot, QuotaWindow } from "@/api/generated";

/** Shares used from which a limit asks for attention. */
const WARNING_PERCENT = 75;
const CRITICAL_PERCENT = 90;
/** Turns and the sidebar read limits again well before this. */
const STALE_AFTER_SECONDS = 15 * 60;

export type QuotaLevel = "ok" | "warning" | "critical" | "reached";

export interface QuotaWindowView {
  window: QuotaWindow;
  /** What is left, 0 to 100; null when unknown, which is not "nothing used". */
  leftPercent: number | null;
  /** Null when unknown, or when the window reset since the figures were read. */
  level: QuotaLevel | null;
  /** The figures are from before the window's last reset. */
  hasReset: boolean;
}

function windowLevel(used: number, reached: boolean): QuotaLevel {
  if (reached) return "reached";
  if (used >= CRITICAL_PERCENT) return "critical";
  return used >= WARNING_PERCENT ? "warning" : "ok";
}

export function describeQuotaWindow(window: QuotaWindow, now: number): QuotaWindowView {
  const hasReset = window.resets_at != null && window.resets_at <= now;
  const reached = window.reached ?? false;
  const used = window.used_percent ?? (reached ? 100 : null);
  const known = !hasReset && used != null;
  return {
    window,
    // A provider can refuse work a little before its own figure says 100.
    leftPercent: known ? (reached ? 0 : Math.max(0, 100 - used)) : null,
    level: known ? windowLevel(used, reached) : null,
    hasReset,
  };
}

export function describeQuotaWindows(snapshot: QuotaSnapshot, now: number): QuotaWindowView[] {
  return snapshot.windows.map((window) => describeQuotaWindow(window, now));
}

/**
 * The window that sums an account up: the least left. A limit on some models
 * only speaks for the account when it has no general one.
 */
export function tightestWindow(windows: QuotaWindowView[]): QuotaWindowView | null {
  const general = windows.filter(({ window }) => window.scope == null);
  let tightest: QuotaWindowView | null = null;
  for (const view of general.length > 0 ? general : windows) {
    if (view.leftPercent == null) continue;
    if (tightest?.leftPercent == null || view.leftPercent < tightest.leftPercent) tightest = view;
  }
  return tightest;
}

export interface ShownWindow {
  shown: QuotaWindowView | null;
  /** Another limit on the same models is reached, which the figure of the shown one hides. */
  blocked: QuotaWindowView | null;
}

/**
 * The window that stands for an account: the one the user chose, even while
 * its figure is unknown, else the tightest.
 */
export function shownWindow(windows: QuotaWindowView[], chosen: string | null): ShownWindow {
  const shown = windows.find(({ window }) => window.id === chosen);
  if (!shown) return { shown: tightestWindow(windows), blocked: null };
  const blocked = windows.find(
    ({ window, level }) =>
      level === "reached" && (window.scope == null || window.scope === shown.window.scope),
  );
  return { shown, blocked: shown.level === "reached" ? null : (blocked ?? null) };
}

/** Work goes on with paid usage once a window is full. */
export function hasCredits(snapshot: QuotaSnapshot): boolean {
  return Boolean(snapshot.credits?.available || snapshot.credits?.unlimited);
}

export function isQuotaStale(quota: AccountQuota, now: number): boolean {
  if (!quota.snapshot) return false;
  return quota.error != null || now - (quota.read_at ?? 0) > STALE_AFTER_SECONDS;
}

/** The next reset to come, in Unix seconds. */
export function nextReset(snapshot: QuotaSnapshot | null | undefined, now: number): number | null {
  const upcoming = (snapshot?.windows ?? [])
    .map((window) => window.resets_at)
    .filter((resetsAt): resetsAt is number => resetsAt != null && resetsAt > now);
  return upcoming.length > 0 ? Math.min(...upcoming) : null;
}
