import { useEffect } from "react";
import { useRemoteStore } from "@/stores/remote-store";

/**
 * Connected devices have no push channel: while remote access is on, the
 * loopback status is read again every 10 s. Several views want it (the
 * sidebar badge, Settings › Machines); they share one timer.
 */
const STATUS_POLL_MS = 10_000;

let subscribers = 0;
let timer: number | undefined;

/** Keep the remote status fresh while `active`; one poll for every caller. */
export function useRemoteStatusPoll(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    subscribers += 1;
    if (subscribers === 1) {
      timer = window.setInterval(() => void useRemoteStore.getState().refresh(), STATUS_POLL_MS);
    }
    return () => {
      subscribers -= 1;
      if (subscribers === 0) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
  }, [active]);
}
