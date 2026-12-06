import { isBrowserRemote } from "@/lib/remote/device-token";

/**
 * When the app offers season mode on its own: once per holiday season, from
 * December 1st to January 6th, on the launch that follows an update or right
 * after onboarding. The season already offered is kept on this device, so a
 * "Not now" holds until next December. A remote browser never offers it.
 */

const SEASON_INVITE_KEY = "cadencr.seasonModeOffered";
const DECEMBER = 11;
const JANUARY = 0;
/** Epiphany: the last day the invite can still show. */
const LAST_JANUARY_DAY = 6;

/**
 * The holiday season `now` falls in, named after the year its December is in
 * (January 3rd, 2027 belongs to season "2026"), or null outside the season.
 */
export function holidaySeasonId(now: Date): string | null {
  const month = now.getMonth();
  if (month === DECEMBER) return String(now.getFullYear());
  if (month === JANUARY && now.getDate() <= LAST_JANUARY_DAY) {
    return String(now.getFullYear() - 1);
  }
  return null;
}

/** The season to offer season mode for now, or null when there is nothing to offer. */
export function seasonToOffer(now: Date): string | null {
  const season = holidaySeasonId(now);
  if (season == null || isBrowserRemote() || wasSeasonOffered(season)) return null;
  return season;
}

function wasSeasonOffered(season: string): boolean {
  try {
    return localStorage.getItem(SEASON_INVITE_KEY) === season;
  } catch (error) {
    console.warn("[season] failed to read the season-mode invite:", error);
    return false;
  }
}

export function markSeasonOffered(season: string): void {
  try {
    localStorage.setItem(SEASON_INVITE_KEY, season);
  } catch (error) {
    console.warn("[season] failed to remember the season-mode invite:", error);
  }
}
