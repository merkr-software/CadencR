import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

/** Past this many, a segment is too thin to be counted. */
const MAX_SEGMENTS = 24;

/** How far the list is: a segment per todo, done, then under way, then to do. */
export function TodoBar({
  done,
  active,
  total,
}: {
  done: number;
  active: number;
  total: number;
}): ReactElement {
  const parts = [
    { count: done, color: "bg-[var(--acc-green)]" },
    { count: active, color: "bg-[var(--acc-yellow)]" },
    { count: Math.max(0, total - done - active), color: "bg-foreground/[0.12]" },
  ].filter(({ count }) => count > 0);
  const segments =
    total > MAX_SEGMENTS
      ? parts
      : parts.flatMap(({ count, color }) =>
          Array.from({ length: count }, () => ({ count: 1, color })),
        );
  return (
    <div aria-hidden data-todo-bar className="flex h-1.5 gap-0.5">
      {segments.map(({ count, color }, index) => (
        <span
          key={index}
          className={cn("min-w-px basis-0 rounded-[2px]", color)}
          style={{ flexGrow: count }}
        />
      ))}
    </div>
  );
}
