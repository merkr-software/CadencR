import type { QuotaUnavailable, QuotaWindow } from "@/api/generated";
import { formatChartNumber, formatExactNumber } from "@/lib/format-number";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { QuotaPace } from "./quota-pace";

const HOUR = 60;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** A window named by its length: "5-hour limit", "Weekly limit". */
export function quotaWindowName(t: UiTranslator, window: QuotaWindow, locale: string): string {
  const minutes = window.duration_minutes;
  if (minutes == null) return t("quota.window.unnamed", "Limit");
  if (minutes === WEEK) return t("quota.window.weekly", "Weekly limit");
  if (minutes === DAY) return t("quota.window.daily", "Daily limit");
  if (minutes % DAY === 0) {
    const days = formatExactNumber(minutes / DAY, locale);
    return t("quota.window.days", "{{days}}-day limit", { days });
  }
  if (minutes % HOUR === 0) {
    const hours = formatExactNumber(minutes / HOUR, locale);
    return t("quota.window.hours", "{{hours}}-hour limit", { hours });
  }
  const shown = formatExactNumber(minutes, locale);
  return t("quota.window.minutes", "{{minutes}}-minute limit", { minutes: shown });
}

/** The window's name with the models it is about: "Weekly limit · Opus". */
export function quotaWindowLabel(t: UiTranslator, window: QuotaWindow, locale: string): string {
  const name = quotaWindowName(t, window, locale);
  return window.scope ? `${name} · ${window.scope}` : name;
}

/** Rounded towards less: 0.4% left is not shown as spent, nor 99.6% used as room. */
export function formatLeft(leftPercent: number): number {
  return leftPercent > 0 && leftPercent < 1 ? 1 : Math.floor(leftPercent);
}

/** Good or bad news first, then the gap, counted like the bar: in what is left. */
export function quotaPaceText(t: UiTranslator, pace: QuotaPace, locale: string): string {
  const points = formatExactNumber(pace.gapPoints, locale);
  switch (pace.state) {
    case "fast":
      return t("quota.pace.fast", "Too fast: {{points}} points less left than at a steady pace", {
        points,
      });
    // No promise: within the tolerance, it can still run out a little before the reset.
    case "steady":
      return t("quota.pace.steady", "Close to a steady pace");
    case "slow":
      return t(
        "quota.pace.slow",
        "Room to spare: {{points}} points more left than at a steady pace",
        { points },
      );
  }
}

/** A plain number is shortened ("61363.3460200000"); a provider's own wording stays. */
export function formatBalance(balance: string, locale: string): string {
  return /^\d+(\.\d+)?$/.test(balance) ? formatChartNumber(Number(balance), locale) : balance;
}

export function quotaUnavailableText(t: UiTranslator, why: QuotaUnavailable): string {
  return why === "not_applicable"
    ? t(
        "quota.unavailable.notApplicable",
        "This account has no plan limits: it is billed by usage, or signed in through another service.",
      )
    : t("quota.unavailable.notSupported", "This provider doesn't report its limits to CadencR.");
}
