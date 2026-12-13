import * as React from "react";
import * as ProgressPrimitive from "radix-ui/progress";
import { cn } from "@/lib/utils";

function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn("relative h-1.5 w-full overflow-hidden rounded-full bg-primary/20", className)}
      value={value}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          "h-full w-full flex-1 bg-primary transition-transform",
          value === null && "animate-pulse",
        )}
        style={{ transform: `translateX(-${100 - (value ?? 45)}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
