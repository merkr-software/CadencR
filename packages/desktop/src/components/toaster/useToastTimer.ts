import { useEffect, useRef } from "react";
import { toastLifetime } from "@/lib/toast/lifetime";
import { dismissToast } from "@/lib/toast/store";
import type { ToastRecord } from "@/lib/toast/types";

/** What is left at least once the pointer moves away: never gone in the same instant. */
const MIN_LEFT_MS = 1_000;

/** Runs down the toast's time on screen, unless `paused`; starts over when it is shown again. */
export function useToastTimer(toast: ToastRecord, paused: boolean): void {
  const { id, revision } = toast;
  const lifetime = toastLifetime(toast);
  const left = useRef(lifetime);

  useEffect(() => {
    left.current = lifetime;
  }, [lifetime, revision]);

  useEffect(() => {
    if (paused || lifetime === Infinity) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => dismissToast(id), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(MIN_LEFT_MS, left.current - (Date.now() - startedAt));
    };
  }, [id, lifetime, paused, revision]);
}
