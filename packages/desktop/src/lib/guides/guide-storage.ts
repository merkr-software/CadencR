/**
 * What this device alone remembers of the guides. Best effort: without it a
 * guide shows a little sooner or later, so a failure is not worth a toast.
 */
export function readGuideStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn(`[guides] failed to read ${key}:`, error);
    return null;
  }
}

/** When a guide a newcomer has yet to learn last opened by itself. */
export const LAST_AUTO_GUIDE_KEY = "cadencr.guides.lastAutoOpenedAt";
/** When a guide was last on screen, whoever opened it. */
export const LAST_GUIDE_KEY = "cadencr.guides.lastShownAt";

/** A date `noteGuideTime` wrote, in ms since the epoch. */
export function readGuideTime(key: string): number | null {
  const at = Number(readGuideStorage(key) ?? Number.NaN);
  return Number.isFinite(at) ? at : null;
}

export function noteGuideTime(key: string): void {
  writeGuideStorage(key, String(Date.now()));
}

/** Null removes it. */
export function writeGuideStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`[guides] failed to write ${key}:`, error);
  }
}
