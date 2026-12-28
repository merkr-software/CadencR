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

/** Null removes it. */
export function writeGuideStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`[guides] failed to write ${key}:`, error);
  }
}
