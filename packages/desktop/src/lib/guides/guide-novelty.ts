import { APP_VERSION } from "@/lib/app-version";
import { NEWCOMER_BASELINE } from "./guide-eligibility";
import { readGuideStorage, writeGuideStorage } from "./guide-storage";

/** The version a newcomer installed, on this device. */
export const INSTALLED_VERSION_KEY = "cadencr.guides.installedVersion";

/** Called on the first launch ever: what comes after this version is an update's. */
export function recordInstalledVersion(): void {
  if (readGuideStorage(INSTALLED_VERSION_KEY) === null) {
    writeGuideStorage(INSTALLED_VERSION_KEY, APP_VERSION);
  }
}

/**
 * The version after which a concept is a novelty an update brought, rather than
 * something a newcomer has yet to discover. Null when no update can be told.
 */
export function noveltiesSince(baseline: string | null): string | null {
  return baseline === NEWCOMER_BASELINE ? readGuideStorage(INSTALLED_VERSION_KEY) : baseline;
}
