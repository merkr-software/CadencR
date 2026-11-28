import { useSyncExternalStore } from "react";

let inFlightCount = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Records that an HTTP API request has started; returns an idempotent finish callback. */
export function trackInFlightApiRequest(): () => void {
  let finished = false;
  inFlightCount += 1;
  notify();
  return () => {
    if (finished) return;
    finished = true;
    inFlightCount = Math.max(0, inFlightCount - 1);
    notify();
  };
}

export function getInFlightApiCount(): number {
  return inFlightCount;
}

function subscribeInFlightApi(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Number of API requests currently in flight through the shared HTTP client. */
export function useInFlightApiCount(): number {
  return useSyncExternalStore(subscribeInFlightApi, getInFlightApiCount, getInFlightApiCount);
}

/** Tests only. */
export function __resetInFlightApiForTests(): void {
  inFlightCount = 0;
  notify();
}
