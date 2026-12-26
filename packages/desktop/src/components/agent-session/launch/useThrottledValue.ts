import { useEffect, useState } from "react";

/** Output can come hundreds of lines a second; the eye follows a few. */
export const OUTPUT_INTERVAL_MS = 260;

/** `value` at most once per interval; the last one always shows. */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [shown, setShown] = useState({ value, at: 0 });
  useEffect(() => {
    if (Object.is(shown.value, value)) return undefined;
    const wait = Math.max(0, shown.at + intervalMs - Date.now());
    const timer = setTimeout(() => setShown({ value, at: Date.now() }), wait);
    return () => clearTimeout(timer);
  }, [intervalMs, shown, value]);
  return shown.value;
}
