import { memo, type ReactElement } from "react";
import { cn } from "@/lib/utils";
import { useHandOver } from "../useHandOver";

/**
 * A line of text whose new value scrolls in from below as the previous one
 * scrolls out. It mounts still, and swaps at once with animations off.
 */
export const LaunchSwap = memo(function LaunchSwap({
  text,
  className,
}: {
  text: string;
  className?: string;
}): ReactElement {
  const { handOver, endHandOver } = useHandOver(text);
  return (
    <span className={cn("launch-swap", className)}>
      {handOver && (
        <span key={`out:${handOver.leavingId}`} data-leaving aria-hidden className="truncate">
          {handOver.leavingId}
        </span>
      )}
      <span
        key={text}
        data-entering={handOver !== null || undefined}
        onAnimationEnd={endHandOver}
        className="truncate"
      >
        {text}
      </span>
    </span>
  );
});
