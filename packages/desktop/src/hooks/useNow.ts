import { startTransition, useEffect, useState } from "react";
import { useWorkspaceActivity, whileActive } from "@/components/workspace-pool/workspace-activity";

/**
 * Delay until `nowMs` next crosses a whole `intervalMs` counted from `anchorMs`,
 * landing just past the boundary so a floored display has already moved.
 */
export function msUntilNextTick(nowMs: number, anchorMs: number, intervalMs: number): number {
  const phase = (((nowMs - anchorMs) % intervalMs) + intervalMs) % intervalMs;
  return intervalMs - phase + 5;
}

/**
 * Wall clock that ticks only while something on screen needs it — and stands
 * down while its pooled workspace is hidden, catching up in a transition on
 * return so switching conversations never re-renders in the switch commit.
 * With an `anchorMs`, ticks land on that instant's whole intervals — an
 * elapsed timer anchored to a shared (server-stamped) start then flips on
 * every device at once instead of at each one's mount time.
 */
export function useNow(
  active: boolean,
  intervalMs = 1_000,
  anchorMs: number | null = null,
): number {
  const activity = useWorkspaceActivity();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let firstStart = true;
    return whileActive(activity, () => {
      if (firstStart) {
        firstStart = false;
        setNow(Date.now());
      } else {
        // Resuming from a hidden pooled workspace: never re-render synchronously
        // inside WorkspaceSlot's activation layout effect.
        startTransition(() => setNow(Date.now()));
      }
      if (anchorMs == null) {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
      }
      let timer: ReturnType<typeof setTimeout>;
      const schedule = (): void => {
        timer = setTimeout(
          () => {
            setNow(Date.now());
            schedule();
          },
          msUntilNextTick(Date.now(), anchorMs, intervalMs),
        );
      };
      schedule();
      return () => clearTimeout(timer);
    });
  }, [active, activity, intervalMs, anchorMs]);
  return now;
}
