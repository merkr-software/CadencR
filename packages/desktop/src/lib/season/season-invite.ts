import { isBrowserRemote } from "@/lib/remote/device-token";
import { seasonEventAt, seasonOccurrence, type SeasonEvent } from "@/lib/season/season-events";

/**
 * When the app offers season mode on its own: once per occurrence of an event
 * (see `season-events.ts`), on the launch that follows an update or right after
 * onboarding. Each occurrence already offered is kept on this device, so a
 * "Not now" holds until the next event. A remote browser never offers it.
 */

const inviteKey = (occurrence: string): string => `cadencr.seasonModeOffered.${occurrence}`;

export interface SeasonOffer {
  event: SeasonEvent;
  /** This year's edition of the event (see `seasonOccurrence`). */
  occurrence: string;
}

/** The event to offer season mode for now, or null when there is nothing to offer. */
export function seasonToOffer(now: Date): SeasonOffer | null {
  const event = seasonEventAt(now);
  const occurrence = event && seasonOccurrence(event, now);
  if (event == null || occurrence == null) return null;
  if (isBrowserRemote() || wasSeasonOffered(occurrence)) return null;
  return { event, occurrence };
}

function wasSeasonOffered(occurrence: string): boolean {
  try {
    return localStorage.getItem(inviteKey(occurrence)) != null;
  } catch (error) {
    console.warn("[season] failed to read the season-mode invite:", error);
    return false;
  }
}

export function markSeasonOffered(occurrence: string): void {
  try {
    localStorage.setItem(inviteKey(occurrence), "true");
  } catch (error) {
    console.warn("[season] failed to remember the season-mode invite:", error);
  }
}
