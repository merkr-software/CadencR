import { useEffect, useRef } from "react";

const TYPED_IN = "input, textarea, select, [contenteditable], [role=menu], [role=dialog]";

/**
 * Single keys for the whole page, never while the user types or has a menu
 * open. A handler returns `false` to leave the key alone.
 */
export function useKeys(keys: Record<string, () => void | false>, enabled = true): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest(TYPED_IN)) return;
      const handler = Object.hasOwn(latest.current, event.key)
        ? latest.current[event.key]
        : undefined;
      if (handler && handler() !== false) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
