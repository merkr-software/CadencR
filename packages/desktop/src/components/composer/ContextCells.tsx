import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

/** Cells of the segmented gauge; each one is 5% of the window. */
const CELLS = 20;

/** How much of the context window is used, as a segmented gauge in `tone`. */
export function ContextCells({ ratio, tone }: { ratio: number; tone: string }): ReactElement {
  const filled = Math.min(CELLS, Math.round(ratio * CELLS));
  return (
    <span aria-hidden className="grid grid-cols-[repeat(20,1fr)] gap-[2px]">
      {Array.from({ length: CELLS }, (_, cell) => (
        <span
          key={cell}
          className={cn(
            "h-1.5 rounded-[1px] transition-colors duration-200",
            cell >= filled && "bg-foreground/[0.12]",
          )}
          style={cell < filled ? { backgroundColor: tone } : undefined}
        />
      ))}
    </span>
  );
}
