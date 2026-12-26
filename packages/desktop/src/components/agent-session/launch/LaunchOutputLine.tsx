import { memo, useMemo } from "react";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import { latestOutputLine } from "@/lib/launch/setup-run";
import type { SessionEntry } from "@/stores/ws-session-types";
import { LaunchSwap } from "./LaunchSwap";
import { OUTPUT_INTERVAL_MS, useThrottledValue } from "./useThrottledValue";

const selectSetupOutput = (entry: SessionEntry | undefined) => ({
  // Before the first command, only the shell's own startup talks.
  output: entry && entry.worktreeSetupReached >= 0 ? entry.worktreeSetupOutput : undefined,
});

/** The latest line the running setup command printed. */
export const LaunchOutputLine = memo(function LaunchOutputLine({
  sessionId,
}: {
  sessionId: string;
}) {
  const { output } = useWorkspaceSessionSelector(sessionId, selectSetupOutput);
  const latest = useMemo(() => latestOutputLine(output ?? []), [output]);
  const line = useThrottledValue(latest, OUTPUT_INTERVAL_MS);
  if (line === null) return null;
  return (
    <LaunchSwap text={line} className="flex-1 font-mono text-[11px] text-muted-foreground/75" />
  );
});
