/**
 * Output of a backgroundable Git run (merge, update), in the same bash block
 * as the commit and push panes. It reads one feature's slice of the run's
 * store through narrow selectors, so a chunk re-renders only this pane.
 */
import { memo, type ReactElement } from "react";
import { Loader2 } from "lucide-react";

import { BashBlock } from "@/components/BashBlock";
import type { GitOutputStoreBundle } from "@/stores/createGitOutputStore";

interface GitRunOutputPaneProps {
  featureId: number;
  output: GitOutputStoreBundle;
  /** Header of the block (`git merge`): the run's own lines name the steps. */
  command: string;
  /** Footer while running: tells the user they may leave. */
  runningHint: string;
}

export const GitRunOutputPane = memo(function GitRunOutputPane({
  featureId,
  output,
  command,
  runningHint,
}: GitRunOutputPaneProps): ReactElement | null {
  const text = output.useStore(output.selectOutput(featureId));
  const status = output.useStore(output.selectStatus(featureId));
  const running = status === "running";
  if (!text && !running) return null;
  return (
    <BashBlock
      command={command}
      content={text}
      running={running}
      // Red only once the run has ended in failure, never mid-stream.
      isError={status === "error"}
      bodyExtraClassName="max-h-64 overflow-y-auto"
      runningFooter={
        <div className="mt-1 flex items-center gap-1.5 border-t border-zinc-800 pt-1 text-[11px] text-zinc-500">
          <Loader2 className="size-3 animate-spin" />
          {runningHint}
        </div>
      }
    />
  );
});
