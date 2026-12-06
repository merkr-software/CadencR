import { APP_VERSION } from "@/lib/app-version";

/** localStorage key tracking the last `APP_VERSION` this device ran. */
const LAST_SEEN_VERSION_KEY = "cadencr.lastSeenAppVersion";

/**
 * What this launch of the app is, from the last `APP_VERSION` this device
 * recorded: the very first one (nothing recorded, so a fresh install that just
 * went through onboarding), the first one after an update, or a plain restart.
 */
export type AppLaunch =
  | { kind: "first" }
  | { kind: "updated"; previousVersion: string }
  | { kind: "same" };

export function classifyLaunch(lastSeen: string | null, current: string): AppLaunch {
  if (lastSeen == null || lastSeen === "") return { kind: "first" };
  if (lastSeen !== current) return { kind: "updated", previousVersion: lastSeen };
  return { kind: "same" };
}

/** Reads what this launch is. Pure read: `recordAppLaunch` writes the new version. */
export function readAppLaunch(): AppLaunch {
  return classifyLaunch(readLastSeenVersion(), APP_VERSION);
}

/** Records the running version, so the next launch reads as a plain restart. */
export function recordAppLaunch(): void {
  try {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, APP_VERSION);
  } catch (error) {
    console.warn("[launch] failed to persist last-seen version:", error);
  }
}

function readLastSeenVersion(): string | null {
  try {
    return localStorage.getItem(LAST_SEEN_VERSION_KEY);
  } catch (error) {
    console.warn("[launch] failed to read last-seen version:", error);
    return null;
  }
}
