import { memo, type ReactElement } from "react";
import { useNow } from "@/hooks/useNow";
import { serverToLocalMs } from "@/lib/server-clock";
import { formatTurnDuration } from "@/lib/turn-clock";

/** Time since a server-clock instant. A leaf: its tick re-renders this text only. */
export const LaunchElapsed = memo(function LaunchElapsed({
  sinceMs,
}: {
  sinceMs: number;
}): ReactElement {
  const anchor = serverToLocalMs(sinceMs);
  const now = useNow(true, 1_000, anchor);
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {formatTurnDuration(now - anchor)}
    </span>
  );
});
