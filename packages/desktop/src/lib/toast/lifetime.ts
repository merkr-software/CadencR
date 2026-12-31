import type { ToastRecord } from "./types";

const PASSING_MS = 4_000;
/** Something to read, or a button to reach. */
const HELD_MS = 8_000;

type Lifetime = Pick<ToastRecord, "tone" | "duration" | "action" | "cancel">;

/** How long the toast stays on screen; `Infinity` until it is closed. */
export function toastLifetime(toast: Lifetime): number {
  if (toast.tone === "loading") return Infinity;
  return toast.duration ?? (isHeldToast(toast) ? HELD_MS : PASSING_MS);
}

/**
 * A toast that asks for something (an error, a warning, a button) waits to be
 * seen: its time only runs while it is on screen in a visible window. The
 * others go by the clock, so that coming back to the window never replays
 * everything that went well meanwhile.
 */
export function isHeldToast({ tone, action, cancel }: Lifetime): boolean {
  return tone === "error" || tone === "warning" || action !== undefined || cancel !== undefined;
}
